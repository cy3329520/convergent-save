import { test } from "node:test";
import assert from "node:assert/strict";
import { defineSchema, stamp } from "../dist/index.js";
import {
  createLocalStorageStore,
  createAsyncKVStore,
  syncSave,
} from "../dist/adapters.js";

const schema = defineSchema({
  progress: "max",
  achievements: "union",
  playerName: "lww",
});

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function memoryStore(initial, { failLoad = false, failSave = false } = {}) {
  return {
    data: initial,
    saveCalls: 0,
    async load() {
      if (failLoad) throw new Error("network down");
      return this.data === null ? null : JSON.parse(JSON.stringify(this.data));
    },
    async save(data) {
      this.saveCalls++;
      if (failSave) throw new Error("quota exceeded");
      this.data = JSON.parse(JSON.stringify(data));
    },
  };
}

test("localStorage adapter round-trips through injected storage", async () => {
  const storage = fakeStorage();
  const store = createLocalStorageStore("save", storage);
  assert.equal(await store.load(), null);
  await store.save({ progress: 3 });
  assert.equal(storage.map.get("save"), '{"progress":3}');
  assert.deepEqual(await store.load(), { progress: 3 });
});

test("localStorage adapter rejects corrupt JSON instead of returning garbage", async () => {
  const store = createLocalStorageStore("save", fakeStorage({ save: "{oops" }));
  await assert.rejects(() => store.load(), /not valid JSON/);
});

test("async KV adapter accepts string, object and null values", async () => {
  const backing = new Map();
  const kv = {
    get: async (k) => (backing.has(k) ? backing.get(k) : null),
    set: async (k, v) => backing.set(k, v),
  };
  const store = createAsyncKVStore(kv, "cloud-save");
  assert.equal(await store.load(), null);
  await store.save({ progress: 9 });
  assert.deepEqual(await store.load(), { progress: 9 });

  backing.set("cloud-save", { progress: 10 }); // some backends pre-parse
  assert.deepEqual(await store.load(), { progress: 10 });

  backing.set("cloud-save", "not json");
  await assert.rejects(() => store.load(), /not valid JSON/);
});

test("syncSave merges local + cloud and writes both sides", async () => {
  const local = memoryStore({ progress: 8, achievements: ["a"] });
  const cloud = memoryStore({ progress: 5, achievements: ["b"] });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.merged, { progress: 8, achievements: ["a", "b"] });
  assert.deepEqual(local.data, result.merged);
  assert.deepEqual(cloud.data, result.merged);
  assert.ok(result.decisions.length > 0);
});

test("syncSave: cloud load failure keeps local and does NOT overwrite cloud", async () => {
  const local = memoryStore({ progress: 8, achievements: ["a"] });
  const cloud = memoryStore({ progress: 99, achievements: ["z"] }, { failLoad: true });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "partial");
  assert.equal(result.cloudLoaded, false);
  assert.match(result.errors.cloudLoad.message, /network down/);
  assert.equal(result.localSaved, true);
  assert.equal(result.cloudSaved, false);
  assert.equal(cloud.saveCalls, 0, "a side that failed to load must not be overwritten");
  assert.deepEqual(cloud.data, { progress: 99, achievements: ["z"] }, "cloud data untouched");
  assert.deepEqual(local.data, { progress: 8, achievements: ["a"] });
});

test("syncSave: local load failure still preserves and re-saves cloud", async () => {
  const local = memoryStore({ progress: 1 }, { failLoad: true });
  const cloud = memoryStore({ progress: 5, achievements: ["b"] });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "partial");
  assert.equal(local.saveCalls, 0);
  assert.equal(result.cloudSaved, true);
  assert.deepEqual(result.merged, { progress: 5, achievements: ["b"] });
});

test("syncSave: one save failure does not roll back the other side", async () => {
  const local = memoryStore({ progress: 8 });
  const cloud = memoryStore({ progress: 5 }, { failSave: true });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "partial");
  assert.equal(result.localSaved, true);
  assert.equal(result.cloudSaved, false);
  assert.match(result.errors.cloudSave.message, /quota/);
  assert.deepEqual(local.data, { progress: 8 });
});

test("syncSave: both loads failing writes nothing", async () => {
  const local = memoryStore({ progress: 1 }, { failLoad: true });
  const cloud = memoryStore({ progress: 2 }, { failLoad: true });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "failed");
  assert.equal(result.merged, null);
  assert.equal(local.saveCalls + cloud.saveCalls, 0);
});

test("syncSave: both empty -> 'empty', or seeds both sides from initial", async () => {
  const local = memoryStore(null);
  const cloud = memoryStore(null);
  const empty = await syncSave({ schema, local, cloud });
  assert.equal(empty.status, "empty");
  assert.equal(empty.merged, null);
  assert.equal(local.saveCalls + cloud.saveCalls, 0);

  const initial = { progress: 0, achievements: [], playerName: stamp("new", 1, "phone") };
  const seeded = await syncSave({ schema, local, cloud, initial });
  assert.equal(seeded.status, "ok");
  assert.deepEqual(local.data, initial);
  assert.deepEqual(cloud.data, initial);
});

test("syncSave: empty cloud receives the local save (first upload)", async () => {
  const local = memoryStore({ progress: 8, achievements: ["a"] });
  const cloud = memoryStore(null);
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "ok");
  assert.deepEqual(cloud.data, { progress: 8, achievements: ["a"] });
});

test("syncSave: load failure + empty other side is 'partial', not 'empty'", async () => {
  const local = memoryStore(null, { failLoad: true });
  const cloud = memoryStore(null);
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "partial");
  assert.equal(result.merged, null);
  assert.ok(result.errors.localLoad);
  assert.equal(cloud.saveCalls, 0);
});

test("adapters reject non-object JSON as a load failure, other side still syncs", async () => {
  const local = createLocalStorageStore("save", fakeStorage({ save: "[1,2]" }));
  await assert.rejects(() => local.load(), /not a save object/);
  const cloud = memoryStore({ progress: 7 });
  const result = await syncSave({ schema, local, cloud });
  assert.equal(result.status, "partial");
  assert.equal(result.localLoaded, false);
  assert.equal(result.cloudSaved, true);
  assert.equal(cloud.data.progress, 7);
});
