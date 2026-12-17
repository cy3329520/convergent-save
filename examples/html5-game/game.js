/**
 * Minimal HTML5-game integration sketch.
 *
 * In a real game you would `npm install convergent-save` and import from
 * "convergent-save"; the relative import below lets this example run from
 * a checkout after `npm run build`.
 */
import {
  defineSchema,
  incrementCounter,
  nextStamp,
  totalCounter,
} from "../../dist/index.js";
import {
  createLocalStorageStore,
  createAsyncKVStore,
  syncSave,
} from "../../dist/adapters.js";

// A stable per-device id: generate once, persist it, reuse forever.
// Counters and lww tie-breaks depend on it being stable and unique.
export function getDeviceId(storage) {
  let id = storage.getItem("device-id");
  if (!id) {
    id = `device-${Math.random().toString(36).slice(2, 10)}`;
    storage.setItem("device-id", id);
  }
  return id;
}

export const saveSchema = defineSchema({
  progress: "max",
  bestScore: "max",
  bestTimeMs: "min",
  coinsEarned: "counter",
  coinsSpent: "counter",
  achievements: "union",
  unlockedLevels: "union",
  playerName: "lww",
  history: { type: "appendLog", cap: 100 },
  settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
});

export function newSave(deviceId) {
  return {
    progress: 0,
    bestScore: 0,
    coinsEarned: {},
    coinsSpent: {},
    achievements: [],
    unlockedLevels: [1],
    playerName: nextStamp(undefined, "player", deviceId),
    history: [],
    settings: {
      volume: nextStamp(undefined, 0.8, deviceId),
      muted: nextStamp(undefined, false, deviceId),
    },
  };
}

export function coinBalance(save) {
  return totalCounter(save.coinsEarned) - totalCounter(save.coinsSpent);
}

/** Gameplay mutations: always go through the helpers. */
export function applyLevelComplete(save, deviceId, level, coins, score) {
  save.progress = Math.max(save.progress, level);
  save.bestScore = Math.max(save.bestScore, score);
  save.coinsEarned = incrementCounter(save.coinsEarned, deviceId, coins);
  if (!save.unlockedLevels.includes(level + 1)) {
    save.unlockedLevels = [...save.unlockedLevels, level + 1].sort((a, b) => a - b);
  }
  save.history = [
    ...save.history,
    { id: `${deviceId}-${save.history.length + 1}`, ts: save.history.length + 1, event: "level-complete", level },
  ];
  return save;
}

export function applyPurchase(save, deviceId, item, cost) {
  if (coinBalance(save) < cost) return false;
  // Spending grows coinsSpent; no stale cloud save can refund it.
  save.coinsSpent = incrementCounter(save.coinsSpent, deviceId, cost);
  save.history = [
    ...save.history,
    { id: `${deviceId}-buy-${totalCounter(save.coinsSpent)}`, ts: save.history.length + 1, event: "shop-purchase", item, cost },
  ];
  return true;
}

/**
 * Sync localStorage with your cloud KV. `cloudKV` is whatever your
 * backend exposes: { get(key) -> Promise<string|null>, set(key, value) }.
 */
export async function syncGameSave({ storage, cloudKV, deviceId }) {
  const local = createLocalStorageStore("my-game-save", storage);
  const cloud = createAsyncKVStore(cloudKV, "my-game-save");
  const result = await syncSave({
    schema: saveSchema,
    local,
    cloud,
    initial: newSave(deviceId),
  });
  if (result.status === "partial" || result.status === "failed") {
    // Keep playing with result.merged if present; retry sync later.
    // A side that failed to load was left untouched on purpose.
    console.warn("save sync incomplete:", result.status, result.errors);
  }
  return result;
}
