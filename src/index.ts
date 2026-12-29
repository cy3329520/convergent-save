/**
 * convergent-save — convergent merging for local and cloud saves.
 *
 * Instead of picking one whole save file (last-write-wins) or comparing
 * saves by a single score, you declare how each field merges. Every
 * built-in strategy is commutative, associative and idempotent, so
 * `merge(a, b) === merge(b, a)`, `merge(merge(a, b), c) ===
 * merge(a, merge(b, c))`, and merging the same save twice changes
 * nothing. Devices can sync in any order, any number of times, and
 * converge on the same result without a server arbitrating.
 *
 * Zero runtime dependencies. Save data must be JSON-serializable.
 */

/** A per-device grow-only counter (G-Counter): deviceId -> count. */
export type Counter = Record<string, number>;

/** A last-writer-wins value stamped with a Lamport clock and device id. */
export interface Lww<T = unknown> {
  value: T;
  /** Lamport clock: increase on every local write; never use wall time. */
  clock: number;
  /** Stable id of the device that wrote this value; breaks clock ties. */
  deviceId: string;
}

/** One append-only log entry. `id` must be unique per logical entry. */
export interface LogEntry {
  id: string;
  /** Optional ordering hint (e.g. a Lamport clock or sequence number). */
  ts?: number;
  clock?: number;
  [key: string]: unknown;
}

export type StrategyName =
  | "max"
  | "min"
  | "counter"
  | "union"
  | "lww"
  | "appendLog"
  | "nested"
  | "custom";

export interface CustomContext {
  /** Dotted path of the field being merged, e.g. "settings.audio". */
  path: string;
}

export type FieldDef =
  | "max"
  | "min"
  | "counter"
  | "union"
  | "lww"
  | "appendLog"
  | { type: "max" }
  | { type: "min" }
  | { type: "counter" }
  | { type: "union" }
  | { type: "lww" }
  | { type: "appendLog"; cap?: number }
  | {
      type: "nested";
      schema: Record<string, FieldDef>;
      unknownFields?: UnknownFieldPolicy;
    }
  | {
      type: "custom";
      /**
       * Your merge function. It receives deep clones, so it cannot mutate
       * the caller's saves. To keep the overall merge convergent, this
       * function must itself be commutative, associative and idempotent —
       * convergent-save cannot guarantee that for custom code.
       */
      merge: (a: unknown, b: unknown, ctx: CustomContext) => unknown;
    };

/**
 * What to do with fields that are present in a save but not declared in
 * the schema:
 * - "merge" (default): merge them convergently (objects recursively,
 *   arrays as a de-duplicated union, conflicting scalars by a
 *   deterministic tie-break) and flag the conflict in explainMerge().
 *   Nothing is dropped, but a conflicting scalar keeps only one value —
 *   declare every field you care about.
 * - "error": throw, listing the undeclared fields. Use this in
 *   development to catch schema drift early.
 */
export type UnknownFieldPolicy = "merge" | "error";

export interface SchemaOptions {
  unknownFields?: UnknownFieldPolicy;
}

/** A normalized field definition, as stored inside a Schema. */
export interface NormalizedField {
  type: StrategyName;
  cap?: number;
  schema?: Schema;
  merge?: (a: unknown, b: unknown, ctx: CustomContext) => unknown;
}

/** A save schema produced by defineSchema(). Treat it as opaque. */
export interface Schema {
  readonly fields: Readonly<Record<string, NormalizedField>>;
  readonly unknownFields: UnknownFieldPolicy;
}

/** One per-field decision made during a merge. */
export interface MergeDecision {
  /** Dotted field path, e.g. "progress" or "settings.volume". */
  path: string;
  /** Strategy that produced the result ("unknown" = undeclared field). */
  strategy: StrategyName | "unknown";
  a: unknown;
  b: unknown;
  result: unknown;
  /** Human-readable explanation of why this result won. */
  reason: string;
  /** True when both sides held different values that had to be resolved. */
  conflict: boolean;
}

export interface ExplainResult<T> {
  merged: T;
  decisions: MergeDecision[];
}

const SHORTHANDS: ReadonlySet<string> = new Set([
  "max",
  "min",
  "counter",
  "union",
  "lww",
  "appendLog",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/*
 * Save data comes from JSON, so keys like "__proto__", "constructor" or
 * "toString" are legitimate field/device names, not prototype tricks.
 * Plain assignment `obj["__proto__"] = v` silently drops the value (or
 * retargets the prototype for object values), and plain reads
 * `obj["toString"]` return inherited members for absent keys. Every
 * dynamic-key read/write below therefore goes through these helpers so
 * such keys round-trip as ordinary own properties.
 */
function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function ownValue(obj: Record<string, unknown>, key: string): unknown {
  return hasOwn(obj, key) ? obj[key] : undefined;
}

function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function clone<T>(v: T): T {
  if (v === undefined || v === null || typeof v !== "object") return v;
  const sc = (globalThis as { structuredClone?: <U>(x: U) => U }).structuredClone;
  if (typeof sc === "function") return sc(v);
  return JSON.parse(JSON.stringify(v)) as T;
}

/** JSON.stringify with recursively sorted object keys (deterministic). */
function stableStringify(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "number") {
    // JSON.stringify collapses NaN/Infinity to "null" and -0 to "0", which
    // made union de-duplication keep whichever of [null]/[NaN] (or [0]/[-0])
    // came first — merge(a, b) and merge(b, a) disagreed. Tag them apart;
    // bare tags cannot collide with strings, which stringify quoted.
    if (Number.isNaN(v)) return "NaN";
    if (v === Infinity) return "Infinity";
    if (v === -Infinity) return "-Infinity";
    if (Object.is(v, -0)) return "-0";
    return String(v);
  }
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  const body = keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
    .join(",");
  return `{${body}}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

/** Deterministic total order over JSON values, for tie-breaks and sorting. */
function compareValues(a: unknown, b: unknown): number {
  const rank = (v: unknown): number =>
    typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") {
    // Total order incl. non-finite values: -Infinity < finite < Infinity
    // < NaN, and -0 < 0. Plain a - b is NaN whenever either side is NaN
    // or both are the same infinity, leaving sort order input-dependent.
    if (Number.isNaN(a) || Number.isNaN(b)) {
      return Number.isNaN(a) === Number.isNaN(b) ? 0 : Number.isNaN(a) ? 1 : -1;
    }
    if (a !== b) return a < b ? -1 : 1;
    if (Object.is(a, -0) !== Object.is(b, -0)) return Object.is(a, -0) ? -1 : 1;
    return 0;
  }
  const sa = stableStringify(a);
  const sb = stableStringify(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function normalizeField(path: string, def: FieldDef): NormalizedField {
  if (typeof def === "string") {
    if (!SHORTHANDS.has(def)) {
      throw new TypeError(
        `convergent-save: unknown strategy "${def}" for field "${path}". ` +
          `Use one of: max, min, counter, union, lww, appendLog, or an object like { type: "nested", schema: {...} }.`,
      );
    }
    return { type: def as StrategyName };
  }
  if (!isPlainObject(def) || typeof def.type !== "string") {
    throw new TypeError(
      `convergent-save: invalid field definition for "${path}": expected a strategy name or an object with a "type".`,
    );
  }
  switch (def.type) {
    case "max":
    case "min":
    case "counter":
    case "union":
    case "lww":
      return { type: def.type };
    case "appendLog": {
      if (def.cap !== undefined && (!Number.isInteger(def.cap) || def.cap <= 0)) {
        throw new TypeError(
          `convergent-save: appendLog cap for "${path}" must be a positive integer.`,
        );
      }
      return { type: "appendLog", cap: def.cap };
    }
    case "nested": {
      if (!isPlainObject(def.schema)) {
        throw new TypeError(
          `convergent-save: nested field "${path}" needs a "schema" object.`,
        );
      }
      return {
        type: "nested",
        schema: defineSchema(def.schema, { unknownFields: def.unknownFields }),
      };
    }
    case "custom": {
      if (typeof def.merge !== "function") {
        throw new TypeError(
          `convergent-save: custom field "${path}" needs a merge(a, b, ctx) function.`,
        );
      }
      return { type: "custom", merge: def.merge };
    }
    default:
      throw new TypeError(
        `convergent-save: unknown strategy "${String((def as { type: unknown }).type)}" for field "${path}".`,
      );
  }
}

/**
 * Declare how each field of a save merges.
 *
 * ```ts
 * const schema = defineSchema({
 *   progress: "max",            // highest level reached wins
 *   coinsEarned: "counter",     // per-device grow-only counter
 *   coinsSpent: "counter",      // balance = total(earned) - total(spent)
 *   achievements: "union",      // set union
 *   playerName: "lww",          // stamped last-writer-wins
 *   history: { type: "appendLog", cap: 100 },
 *   settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
 * });
 * ```
 */
export function defineSchema(
  fields: Record<string, FieldDef>,
  options: SchemaOptions = {},
): Schema {
  if (!isPlainObject(fields)) {
    throw new TypeError("convergent-save: defineSchema() expects an object of field definitions.");
  }
  const unknownFields = options.unknownFields ?? "merge";
  if (unknownFields !== "merge" && unknownFields !== "error") {
    throw new TypeError(
      `convergent-save: unknownFields must be "merge" or "error", got ${JSON.stringify(unknownFields)}.`,
    );
  }
  const normalized: Record<string, NormalizedField> = {};
  for (const [name, def] of Object.entries(fields)) {
    setOwn(normalized, name, normalizeField(name, def));
  }
  return Object.freeze({ fields: Object.freeze(normalized), unknownFields });
}

/**
 * Build a schema from a JSON description (used by the CLI; also handy if
 * you store your schema next to your save format). Accepts either a flat
 * field map or `{ fields: {...}, unknownFields: "merge" | "error" }`.
 * The "custom" strategy cannot be expressed in JSON and throws.
 */
export function schemaFromJSON(json: unknown): Schema {
  if (!isPlainObject(json)) {
    throw new TypeError("convergent-save: schema JSON must be an object.");
  }
  let fields: Record<string, unknown>;
  let options: SchemaOptions = {};
  if (isPlainObject(json.fields)) {
    fields = json.fields;
    if (json.unknownFields !== undefined) {
      options = { unknownFields: json.unknownFields as UnknownFieldPolicy };
    }
  } else {
    fields = json;
  }
  const rejectCustom = (map: Record<string, unknown>, prefix: string): void => {
    for (const [name, def] of Object.entries(map)) {
      if (isPlainObject(def) && def.type === "custom") {
        throw new TypeError(
          `convergent-save: field "${prefix}${name}" uses "custom", which cannot be expressed in a JSON schema.`,
        );
      }
      if (isPlainObject(def) && def.type === "nested" && isPlainObject(def.schema)) {
        rejectCustom(def.schema, `${prefix}${name}.`);
      }
    }
  };
  rejectCustom(fields, "");
  return defineSchema(fields as Record<string, FieldDef>, options);
}

/* ------------------------------------------------------------------ */
/* Helpers for counter and lww fields                                  */
/* ------------------------------------------------------------------ */

function assertDeviceId(deviceId: string): void {
  if (typeof deviceId !== "string" || deviceId.length === 0) {
    throw new TypeError("convergent-save: deviceId must be a non-empty string.");
  }
}

/**
 * Return a new counter with `deviceId`'s count increased by `amount`
 * (default 1). The input counter is not mutated. Amount must be > 0:
 * a G-Counter only grows — model spending as a second counter.
 */
export function incrementCounter(
  counter: Counter | null | undefined,
  deviceId: string,
  amount = 1,
): Counter {
  assertDeviceId(deviceId);
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw new TypeError("convergent-save: incrementCounter amount must be a positive number.");
  }
  if (counter) {
    for (const [k, n] of Object.entries(counter)) {
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
        throw new TypeError(
          `convergent-save: counter has invalid count for device "${k}": ${String(n)} (counts only grow and must be >= 0).`,
        );
      }
    }
  }
  const keys = new Set(counter ? Object.keys(counter) : []);
  keys.add(deviceId);
  const next: Counter = {};
  for (const k of [...keys].sort()) {
    const current =
      counter && hasOwn(counter, k) ? (counter[k] as number) : 0;
    const updated = current + (k === deviceId ? amount : 0);
    // Two finite counts can still overflow to Infinity, which every
    // other counter check then rejects — refuse to mint a counter
    // totalCounter itself would throw on.
    if (!Number.isFinite(updated)) {
      throw new TypeError(
        `convergent-save: incrementCounter would overflow device "${k}"'s count.`,
      );
    }
    setOwn(next, k, updated);
  }
  return next;
}

/** Total of a counter across all devices. */
export function totalCounter(counter: Counter | null | undefined): number {
  if (!counter) return 0;
  let sum = 0;
  for (const [k, v] of Object.entries(counter)) {
    // Same validation as incrementCounter: a corrupt count (NaN,
    // negative, or a string from a hand-edited save) must not silently
    // poison the total — "3" + 1 used to return the string "031".
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      throw new TypeError(
        `convergent-save: counter has invalid count for device "${k}": ${String(v)} (counts only grow and must be >= 0).`,
      );
    }
    sum += v;
    if (!Number.isFinite(sum)) {
      throw new TypeError("convergent-save: counter total overflows finite numbers.");
    }
  }
  return sum;
}

/** Wrap a value for an "lww" field. `clock` is a Lamport clock. */
export function stamp<T>(value: T, clock: number, deviceId: string): Lww<T> {
  assertDeviceId(deviceId);
  if (typeof clock !== "number" || !Number.isFinite(clock) || clock < 0) {
    throw new TypeError("convergent-save: stamp clock must be a finite number >= 0.");
  }
  return { value: clone(value), clock, deviceId };
}

/**
 * Stamp a new value that causally follows `prev` (clock + 1). Use this
 * for every local write to an lww field; when you receive a save from
 * another device, base your next stamp on the merged value so your
 * clock stays ahead of everything you have seen.
 */
export function nextStamp<T>(
  prev: Lww<unknown> | null | undefined,
  value: T,
  deviceId: string,
): Lww<T> {
  return stamp(value, (prev?.clock ?? 0) + 1, deviceId);
}

/* ------------------------------------------------------------------ */
/* Merge engine                                                        */
/* ------------------------------------------------------------------ */

function fmt(v: unknown): string {
  const s = stableStringify(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

function decide(
  decisions: MergeDecision[],
  path: string,
  strategy: MergeDecision["strategy"],
  a: unknown,
  b: unknown,
  result: unknown,
  reason: string,
  conflict: boolean,
): unknown {
  decisions.push({
    path,
    strategy,
    a: clone(a),
    b: clone(b),
    result: clone(result),
    reason,
    conflict,
  });
  return result;
}

function assertNumber(path: string, strategy: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new TypeError(
      `convergent-save: field "${path}" uses "${strategy}" and must be a finite number, got ${fmt(v)}.`,
    );
  }
  return v;
}

function mergeField(
  path: string,
  def: NormalizedField,
  a: unknown,
  b: unknown,
  decisions: MergeDecision[],
): unknown {
  // Missing on one side: the other side wins as-is. `undefined` means
  // "not present"; use an lww field if you need to record a deletion.
  if (a === undefined || b === undefined) {
    const result = clone(a === undefined ? b : a);
    return decide(
      decisions, path, def.type, a, b, result,
      a === undefined && b === undefined
        ? "absent on both sides"
        : "only present on one side; kept as-is",
      false,
    );
  }
  if (deepEqual(a, b)) {
    // Still normalize through the strategy below for union/appendLog/
    // counter so output ordering is canonical; identical scalars can
    // short-circuit.
    if (def.type === "max" || def.type === "min" || def.type === "lww" || def.type === "custom") {
      return decide(decisions, path, def.type, a, b, clone(a), "identical on both sides", false);
    }
  }

  switch (def.type) {
    case "max":
    case "min": {
      if (a === null || b === null) {
        const result = a === null ? clone(b) : clone(a);
        return decide(decisions, path, def.type, a, b, result, "null treated as unset; kept the set value", false);
      }
      const na = assertNumber(path, def.type, a);
      const nb = assertNumber(path, def.type, b);
      const result = def.type === "max" ? Math.max(na, nb) : Math.min(na, nb);
      const reason =
        na === nb
          ? "equal values"
          : def.type === "max"
            ? `kept higher value (${Math.max(na, nb)} > ${Math.min(na, nb)})`
            : `kept lower value (${Math.min(na, nb)} < ${Math.max(na, nb)})`;
      return decide(decisions, path, def.type, a, b, result, reason, na !== nb);
    }

    case "counter": {
      const read = (v: unknown, side: string): Counter => {
        if (v === null) return {};
        if (!isPlainObject(v)) {
          throw new TypeError(
            `convergent-save: field "${path}" uses "counter" and must be an object of deviceId -> count (${side} side got ${fmt(v)}).`,
          );
        }
        for (const [k, n] of Object.entries(v)) {
          if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
            throw new TypeError(
              `convergent-save: counter "${path}" has invalid count for device "${k}": ${fmt(n)} (counts only grow and must be >= 0).`,
            );
          }
        }
        return v as Counter;
      };
      const ca = read(a, "left");
      const cb = read(b, "right");
      const result: Counter = {};
      for (const k of [...new Set([...Object.keys(ca), ...Object.keys(cb)])].sort()) {
        setOwn(
          result,
          k,
          Math.max(
            (ownValue(ca, k) as number | undefined) ?? 0,
            (ownValue(cb, k) as number | undefined) ?? 0,
          ),
        );
      }
      const ta = totalCounter(ca);
      const tb = totalCounter(cb);
      const tr = totalCounter(result);
      return decide(
        decisions, path, "counter", a, b, result,
        `per-device max; total ${ta} + ${tb} -> ${tr} (no increment is ever lost or double-counted)`,
        !deepEqual(ca, cb),
      );
    }

    case "union": {
      const read = (v: unknown, side: string): unknown[] => {
        if (v === null) return [];
        if (!Array.isArray(v)) {
          throw new TypeError(
            `convergent-save: field "${path}" uses "union" and must be an array (${side} side got ${fmt(v)}).`,
          );
        }
        return v;
      };
      const seen = new Map<string, unknown>();
      for (const item of [...read(a, "left"), ...read(b, "right")]) {
        const key = stableStringify(item);
        if (!seen.has(key)) seen.set(key, clone(item));
      }
      const result = [...seen.values()].sort(compareValues);
      return decide(
        decisions, path, "union", a, b, result,
        `set union: ${result.length} unique item(s), deterministically sorted`,
        !deepEqual(a, b),
      );
    }

    case "lww": {
      const read = (v: unknown, side: string): Lww => {
        if (
          !isPlainObject(v) ||
          typeof v.clock !== "number" ||
          !Number.isFinite(v.clock) ||
          v.clock < 0 ||
          typeof v.deviceId !== "string" ||
          v.deviceId.length === 0 ||
          !("value" in v)
        ) {
          throw new TypeError(
            `convergent-save: field "${path}" uses "lww" and must be stamped with stamp(value, clock, deviceId) (${side} side got ${fmt(v)}).`,
          );
        }
        return v as unknown as Lww;
      };
      const la = read(a, "left");
      const lb = read(b, "right");
      let winner: Lww;
      let reason: string;
      if (la.clock !== lb.clock) {
        winner = la.clock > lb.clock ? la : lb;
        reason = `higher Lamport clock wins (${winner.clock} > ${Math.min(la.clock, lb.clock)}, device "${winner.deviceId}")`;
      } else if (la.deviceId !== lb.deviceId) {
        winner = la.deviceId > lb.deviceId ? la : lb;
        reason = `equal clocks (${la.clock}); deviceId tie-break: "${winner.deviceId}" > "${winner === la ? lb.deviceId : la.deviceId}"`;
      } else {
        // Same clock and device but different values should not happen if
        // clocks are maintained; stay deterministic so merge still converges.
        winner = compareValues(la.value, lb.value) >= 0 ? la : lb;
        reason = "same clock and deviceId; deterministic value tie-break (check your clock handling)";
      }
      return decide(
        decisions, path, "lww", a, b, clone(winner), reason,
        !deepEqual(la.value, lb.value),
      );
    }

    case "appendLog": {
      const read = (v: unknown, side: string): LogEntry[] => {
        if (v === null) return [];
        if (!Array.isArray(v)) {
          throw new TypeError(
            `convergent-save: field "${path}" uses "appendLog" and must be an array of entries (${side} side got ${fmt(v)}).`,
          );
        }
        for (const e of v) {
          if (
            !isPlainObject(e) ||
            (typeof e.id !== "string" &&
              !(typeof e.id === "number" && Number.isFinite(e.id)))
          ) {
            throw new TypeError(
              `convergent-save: appendLog field "${path}" entries must be objects with a string/finite-number "id", got ${fmt(e)}.`,
            );
          }
          // A NaN/Infinity ts or clock makes the sort comparator return
          // NaN, so entry order would depend on argument order and the
          // merge would stop converging. Reject instead of sorting.
          for (const key of ["ts", "clock"] as const) {
            if (key in e && e[key] !== undefined &&
                (typeof e[key] !== "number" || !Number.isFinite(e[key]))) {
              throw new TypeError(
                `convergent-save: appendLog field "${path}" entry ${fmt(e.id)} has invalid "${key}": ${fmt(e[key])} (must be a finite number when present).`,
              );
            }
          }
        }
        return v as LogEntry[];
      };
      const byId = new Map<string, LogEntry>();
      for (const entry of [...read(a, "left"), ...read(b, "right")]) {
        const key = String(entry.id);
        const existing = byId.get(key);
        // Same id, different payload: keep the deterministic winner so
        // merge order cannot change the outcome.
        if (!existing || compareValues(entry, existing) > 0) {
          byId.set(key, clone(entry));
        }
      }
      const orderKey = (e: LogEntry): number =>
        typeof e.ts === "number" ? e.ts : typeof e.clock === "number" ? e.clock : 0;
      let result = [...byId.values()].sort((x, y) => {
        const d = orderKey(x) - orderKey(y);
        if (d !== 0) return d;
        const ix = String(x.id);
        const iy = String(y.id);
        return ix < iy ? -1 : ix > iy ? 1 : 0;
      });
      let capNote = "";
      if (def.cap !== undefined && result.length > def.cap) {
        capNote = `; capped to the latest ${def.cap} of ${result.length} entries`;
        result = result.slice(result.length - def.cap);
      }
      return decide(
        decisions, path, "appendLog", a, b, result,
        `de-duplicated by id, sorted by (ts/clock, id): ${result.length} entr${result.length === 1 ? "y" : "ies"}${capNote}`,
        !deepEqual(a, b),
      );
    }

    case "nested": {
      if (a === null || b === null) {
        const result = clone(a === null ? b : a);
        return decide(decisions, path, "nested", a, b, result, "null treated as unset; kept the set value", false);
      }
      if (!isPlainObject(a) || !isPlainObject(b)) {
        throw new TypeError(
          `convergent-save: field "${path}" uses "nested" and must be an object on both sides.`,
        );
      }
      return mergeObject(def.schema as Schema, a, b, path, decisions);
    }

    case "custom": {
      const result = clone((def.merge as NonNullable<NormalizedField["merge"]>)(clone(a), clone(b), { path }));
      return decide(decisions, path, "custom", a, b, result, "custom merge function", !deepEqual(a, b));
    }
  }
}

function mergeUnknown(
  path: string,
  a: unknown,
  b: unknown,
  decisions: MergeDecision[],
): unknown {
  if (a === undefined || b === undefined) {
    const result = clone(a === undefined ? b : a);
    return decide(decisions, path, "unknown", a, b, result, "undeclared field, only present on one side; kept as-is", false);
  }
  if (deepEqual(a, b)) {
    return decide(decisions, path, "unknown", a, b, clone(a), "undeclared field, identical on both sides", false);
  }
  if (a === null || b === null) {
    const result = clone(a === null ? b : a);
    return decide(decisions, path, "unknown", a, b, result, "undeclared field, null treated as unset", false);
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const result: Record<string, unknown> = {};
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      setOwn(result, k, mergeUnknown(`${path}.${k}`, ownValue(a, k), ownValue(b, k), decisions));
    }
    return result;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const seen = new Map<string, unknown>();
    for (const item of [...a, ...b]) {
      const key = stableStringify(item);
      if (!seen.has(key)) seen.set(key, clone(item));
    }
    const result = [...seen.values()].sort(compareValues);
    return decide(decisions, path, "unknown", a, b, result, "undeclared field: arrays merged as a de-duplicated union — declare it in the schema to control this", true);
  }
  const result = clone(compareValues(a, b) >= 0 ? a : b);
  return decide(
    decisions, path, "unknown", a, b, result,
    "undeclared field with conflicting values: deterministic tie-break kept one value — declare this field in the schema",
    true,
  );
}

function mergeObject(
  schema: Schema,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  basePath: string,
  decisions: MergeDecision[],
): Record<string, unknown> {
  const unknownKeys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => !hasOwn(schema.fields, k))
    .sort();
  if (schema.unknownFields === "error" && unknownKeys.length > 0) {
    throw new Error(
      `convergent-save: undeclared field(s)${basePath ? ` under "${basePath}"` : ""}: ${unknownKeys.join(", ")}. ` +
        `Add them to the schema or set unknownFields: "merge".`,
    );
  }
  const result: Record<string, unknown> = {};
  // Declared fields first, in schema order; then undeclared, sorted.
  // Output shape is identical no matter which save was passed first.
  for (const [name, def] of Object.entries(schema.fields)) {
    const path = basePath ? `${basePath}.${name}` : name;
    const value = mergeField(path, def, ownValue(a, name), ownValue(b, name), decisions);
    if (value !== undefined) setOwn(result, name, value);
  }
  for (const name of unknownKeys) {
    const path = basePath ? `${basePath}.${name}` : name;
    const value = mergeUnknown(path, ownValue(a, name), ownValue(b, name), decisions);
    if (value !== undefined) setOwn(result, name, value);
  }
  return result;
}

function asSaveObject(v: unknown, side: string): Record<string, unknown> {
  if (v === null || v === undefined) return {};
  if (!isPlainObject(v)) {
    throw new TypeError(
      `convergent-save: ${side} save must be a plain object (or null/undefined for "no save yet"), got ${fmt(v)}.`,
    );
  }
  return v;
}

/**
 * Merge two saves according to the schema. Neither input is mutated.
 * `null`/`undefined` means "no save on this side yet".
 */
export function mergeSaves<T extends Record<string, unknown>>(
  schema: Schema,
  a: T | null | undefined,
  b: T | null | undefined,
): T {
  return explainMerge(schema, a, b).merged;
}

/**
 * Like mergeSaves(), but also returns a per-field decision log so you
 * can show users (or yourself, while debugging sync) exactly what was
 * kept and why.
 */
export function explainMerge<T extends Record<string, unknown>>(
  schema: Schema,
  a: T | null | undefined,
  b: T | null | undefined,
): ExplainResult<T> {
  if (!schema || typeof schema !== "object" || !("fields" in schema)) {
    throw new TypeError("convergent-save: first argument must be a schema from defineSchema().");
  }
  const decisions: MergeDecision[] = [];
  const merged = mergeObject(schema, asSaveObject(a, "left"), asSaveObject(b, "right"), "", decisions);
  return { merged: merged as T, decisions };
}

/** Render decisions from explainMerge() as a human-readable report. */
export function formatExplanation(decisions: MergeDecision[]): string {
  if (decisions.length === 0) return "(no fields)";
  return decisions
    .map((d) => {
      const mark = d.conflict ? "!" : " ";
      return `${mark} ${d.path} [${d.strategy}] ${fmt(d.a)} vs ${fmt(d.b)} -> ${fmt(d.result)}\n    ${d.reason}`;
    })
    .join("\n");
}
