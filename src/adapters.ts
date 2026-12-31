/**
 * Storage adapters and the load -> merge -> save sync flow.
 *
 * The rule syncSave() follows: a side that failed to *load* is never
 * overwritten (its real contents are unknown, and writing the other
 * side over it could destroy newer progress). A side that loaded fine
 * — including "empty, no save yet" — receives the merged result. One
 * side failing never loses the other side's data, and the returned
 * status says exactly what happened.
 */
import {
  explainMerge,
  type MergeDecision,
  type Schema,
} from "./index.js";

/** A place a save can be loaded from and written to. */
export interface SaveStore<T = Record<string, unknown>> {
  /** Resolve with the stored save, or null if there is none yet. */
  load(): Promise<T | null>;
  save(data: T): Promise<void>;
}

/** The subset of the Web Storage API this adapter needs. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/**
 * A SaveStore backed by localStorage (or any StorageLike you inject —
 * handy for tests and non-browser runtimes). Values are JSON-encoded.
 * Corrupt JSON makes load() reject, so syncSave() will leave that side
 * untouched instead of overwriting it blindly.
 */
function assertSaveObject<T>(value: unknown, key: string): T | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    // Valid JSON, wrong shape (array/number/string from another app
    // sharing the key, or a hand-edited save). Treat it like corrupt
    // JSON: load() rejects, so syncSave() leaves this side untouched
    // and still syncs the other, instead of the whole sync throwing
    // inside the merge.
    throw new Error(
      `convergent-save: stored value at "${key}" is not a save object; expected a JSON object or null.`,
    );
  }
  return value as T;
}

export function createLocalStorageStore<T = Record<string, unknown>>(
  key: string,
  storage?: StorageLike,
): SaveStore<T> {
  const resolve = (): StorageLike => {
    const s =
      storage ??
      (globalThis as { localStorage?: StorageLike }).localStorage;
    if (!s) {
      throw new Error(
        "convergent-save: no localStorage available; pass a storage object explicitly.",
      );
    }
    return s;
  };
  return {
    async load(): Promise<T | null> {
      const raw = resolve().getItem(key);
      if (raw === null || raw === undefined) return null;
      try {
        return assertSaveObject<T>(JSON.parse(raw), key);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('convergent-save:')) throw err;
        throw new Error(
          `convergent-save: stored value at "${key}" is not valid JSON: ${(err as Error).message}`,
        );
      }
    },
    async save(data: T): Promise<void> {
      resolve().setItem(key, JSON.stringify(data));
    },
  };
}

/** A generic async key-value backend (cloud save API, IndexedDB, ...). */
export interface AsyncKV {
  get(key: string): Promise<unknown>;
  set(key: string, value: string): Promise<void>;
}

/**
 * A SaveStore backed by any async key-value service. `get` may resolve
 * with a JSON string, an already-parsed object, or null/undefined for
 * "no save yet". `set` always receives a JSON string.
 */
export function createAsyncKVStore<T = Record<string, unknown>>(
  kv: AsyncKV,
  key: string,
): SaveStore<T> {
  if (!kv || typeof kv.get !== "function" || typeof kv.set !== "function") {
    throw new TypeError(
      "convergent-save: createAsyncKVStore() needs an object with get(key) and set(key, value) functions.",
    );
  }
  return {
    async load(): Promise<T | null> {
      const raw = await kv.get(key);
      if (raw === null || raw === undefined) return null;
      if (typeof raw === "string") {
        if (raw.length === 0) return null;
        try {
          return assertSaveObject<T>(JSON.parse(raw), key);
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("convergent-save:")) throw err;
          throw new Error(
            `convergent-save: value at "${key}" is not valid JSON: ${(err as Error).message}`,
          );
        }
      }
      if (typeof raw === "object") return assertSaveObject<T>(raw, key);
      throw new Error(
        `convergent-save: value at "${key}" has unexpected type ${typeof raw}; expected a JSON string, an object, or null.`,
      );
    },
    async save(data: T): Promise<void> {
      await kv.set(key, JSON.stringify(data));
    },
  };
}

export interface SyncSaveOptions<T extends Record<string, unknown>> {
  schema: Schema;
  local: SaveStore<T>;
  cloud: SaveStore<T>;
  /**
   * Used when both sides are empty (first run). It is merged in and
   * written to both sides. Without it, an all-empty sync writes nothing.
   */
  initial?: T;
}

export type SyncStatus =
  /** Both sides loaded and both were written. */
  | "ok"
  /** Both sides were empty and no initial save was given; nothing written. */
  | "empty"
  /** Something failed; see the per-side flags and errors. */
  | "partial"
  /** Neither side could be loaded; nothing was merged or written. */
  | "failed";

export interface SyncResult<T> {
  /** The merged save, or null when status is "empty"/"failed". */
  merged: T | null;
  status: SyncStatus;
  localLoaded: boolean;
  cloudLoaded: boolean;
  localSaved: boolean;
  cloudSaved: boolean;
  /** Per-field decisions, when a merge happened. */
  decisions: MergeDecision[];
  errors: {
    localLoad?: Error;
    cloudLoad?: Error;
    localSave?: Error;
    cloudSave?: Error;
  };
}

function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Load local + cloud, merge them convergently, and write the result
 * back to every side that loaded successfully.
 *
 * Failure semantics (the important part):
 * - If one side fails to load, the other side's save is still kept and
 *   re-saved to itself; the failed side is left untouched, because its
 *   real contents are unknown and overwriting it could destroy newer
 *   progress. Retry later — convergence makes retries safe.
 * - If one side fails to save, the other side still gets the merged
 *   save; nothing is rolled back.
 * - If both sides fail to load, nothing is written.
 * - A side that loads as empty (null) is written normally.
 */
export async function syncSave<T extends Record<string, unknown>>(
  options: SyncSaveOptions<T>,
): Promise<SyncResult<T>> {
  const { schema, local, cloud, initial } = options;
  const errors: SyncResult<T>["errors"] = {};

  const [localLoad, cloudLoad] = await Promise.allSettled([
    local.load(),
    cloud.load(),
  ]);

  const localLoaded = localLoad.status === "fulfilled";
  const cloudLoaded = cloudLoad.status === "fulfilled";
  if (!localLoaded) errors.localLoad = asError(localLoad.reason);
  if (!cloudLoaded) errors.cloudLoad = asError(cloudLoad.reason);

  if (!localLoaded && !cloudLoaded) {
    return {
      merged: null,
      status: "failed",
      localLoaded,
      cloudLoaded,
      localSaved: false,
      cloudSaved: false,
      decisions: [],
      errors,
    };
  }

  const localData: T | null =
    localLoad.status === "fulfilled" ? localLoad.value : null;
  const cloudData: T | null =
    cloudLoad.status === "fulfilled" ? cloudLoad.value : null;

  if (localData === null && cloudData === null && initial === undefined) {
    return {
      merged: null,
      // "empty" means both sides loaded and were empty. If a side
      // failed to load, its contents are unknown — that is "partial",
      // not empty, or callers checking only status would miss the
      // failure (and might seed a fresh save over unknown progress).
      status: localLoaded && cloudLoaded ? "empty" : "partial",
      localLoaded,
      cloudLoaded,
      localSaved: false,
      cloudSaved: false,
      decisions: [],
      errors,
    };
  }

  // Merge whatever we have. A side that failed to load contributes
  // nothing (null), and — critically — is excluded from writes below.
  let { merged, decisions } = explainMerge(schema, localData, cloudData);
  if (initial !== undefined && localData === null && cloudData === null) {
    ({ merged, decisions } = explainMerge(schema, initial, null));
  }

  let localSaved = false;
  let cloudSaved = false;
  const writes: Promise<void>[] = [];
  if (localLoaded) {
    writes.push(
      local.save(merged).then(
        () => {
          localSaved = true;
        },
        (err: unknown) => {
          errors.localSave = asError(err);
        },
      ),
    );
  }
  if (cloudLoaded) {
    writes.push(
      cloud.save(merged).then(
        () => {
          cloudSaved = true;
        },
        (err: unknown) => {
          errors.cloudSave = asError(err);
        },
      ),
    );
  }
  await Promise.all(writes);

  const ok =
    localLoaded && cloudLoaded && localSaved && cloudSaved;
  return {
    merged,
    status: ok ? "ok" : "partial",
    localLoaded,
    cloudLoaded,
    localSaved,
    cloudSaved,
    decisions,
    errors,
  };
}
