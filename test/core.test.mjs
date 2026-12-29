import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defineSchema,
  mergeSaves,
  explainMerge,
  formatExplanation,
  incrementCounter,
  totalCounter,
  stamp,
  nextStamp,
  schemaFromJSON,
} from "../dist/index.js";

const schema = defineSchema({
  progress: "max",
  bestTimeMs: "min",
  coinsEarned: "counter",
  coinsSpent: "counter",
  achievements: "union",
  playerName: "lww",
  history: { type: "appendLog", cap: 3 },
  settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
  motto: {
    type: "custom",
    // Convergent custom merge: longer string wins, ties broken lexicographically.
    merge: (a, b) => (a.length !== b.length ? (a.length > b.length ? a : b) : a >= b ? a : b),
  },
});

test("max and min keep the extreme value", () => {
  const m = mergeSaves(schema, { progress: 3, bestTimeMs: 9000 }, { progress: 7, bestTimeMs: 12000 });
  assert.equal(m.progress, 7);
  assert.equal(m.bestTimeMs, 9000);
});

test("counter merges per-device and never double-counts", () => {
  const a = { coinsEarned: { phone: 100, tablet: 5 } };
  const b = { coinsEarned: { phone: 100, desktop: 20 } };
  const m = mergeSaves(schema, a, b);
  assert.deepEqual(m.coinsEarned, { desktop: 20, phone: 100, tablet: 5 });
  assert.equal(totalCounter(m.coinsEarned), 125);
  // Merging the result with either side again changes nothing.
  assert.deepEqual(mergeSaves(schema, m, a).coinsEarned, m.coinsEarned);
});

test("incrementCounter is immutable and validates input", () => {
  const c0 = { phone: 10 };
  const c1 = incrementCounter(c0, "phone", 5);
  const c2 = incrementCounter(c1, "tablet");
  assert.deepEqual(c0, { phone: 10 });
  assert.deepEqual(c2, { phone: 15, tablet: 1 });
  assert.equal(totalCounter(undefined), 0);
  assert.throws(() => incrementCounter(c0, "phone", 0), /positive/);
  assert.throws(() => incrementCounter(c0, "", 1), /deviceId/);
  // Finite inputs can still overflow: never mint an Infinity count that
  // totalCounter would then reject, and never return an Infinity total.
  assert.throws(() => incrementCounter({ phone: 1e308 }, "phone", 1e308), /overflow/);
  assert.throws(() => totalCounter({ phone: 1e308, tablet: 1e308 }), /overflow/);
});

test("union de-duplicates and sorts deterministically", () => {
  const m = mergeSaves(
    schema,
    { achievements: ["b", "a", "a"] },
    { achievements: ["c", "a"] },
  );
  assert.deepEqual(m.achievements, ["a", "b", "c"]);
  const nums = mergeSaves(defineSchema({ levels: "union" }), { levels: [10, 2] }, { levels: [3, 2] });
  assert.deepEqual(nums.levels, [2, 3, 10]); // numeric, not lexicographic
});

test("lww: higher clock wins, deviceId breaks ties deterministically", () => {
  const older = { playerName: stamp("old-name", 2, "phone") };
  const newer = { playerName: stamp("new-name", 5, "tablet") };
  assert.equal(mergeSaves(schema, older, newer).playerName.value, "new-name");
  assert.equal(mergeSaves(schema, newer, older).playerName.value, "new-name");

  const tieA = { playerName: stamp("from-a", 4, "device-a") };
  const tieB = { playerName: stamp("from-b", 4, "device-b") };
  const ab = mergeSaves(schema, tieA, tieB).playerName;
  const ba = mergeSaves(schema, tieB, tieA).playerName;
  assert.deepEqual(ab, ba);
  assert.equal(ab.value, "from-b"); // "device-b" > "device-a"

  assert.equal(nextStamp(newer.playerName, "next", "phone").clock, 6);
  assert.equal(nextStamp(undefined, "first", "phone").clock, 1);
  assert.throws(() => mergeSaves(schema, { playerName: "raw" }, newer), /stamp\(/);
});

test("appendLog de-duplicates by id, sorts deterministically, applies cap", () => {
  const a = {
    history: [
      { id: "a-2", ts: 2, event: "buy" },
      { id: "a-1", ts: 1, event: "start" },
    ],
  };
  const b = {
    history: [
      { id: "b-1", ts: 1, event: "start" },
      { id: "a-2", ts: 2, event: "buy" },
      { id: "b-3", ts: 3, event: "win" },
    ],
  };
  const m = mergeSaves(schema, a, b);
  // 4 unique entries, cap 3 keeps the latest three in (ts, id) order.
  assert.deepEqual(m.history.map((e) => e.id), ["b-1", "a-2", "b-3"]);
  assert.deepEqual(mergeSaves(schema, b, a).history, m.history);
  assert.throws(
    () => mergeSaves(schema, { history: [{ event: "no-id" }] }, { history: [] }),
    /"id"/,
  );
});

test("nested schema merges sub-fields independently", () => {
  const a = { settings: { volume: stamp(0.6, 2, "phone"), muted: stamp(true, 3, "phone") } };
  const b = { settings: { volume: stamp(0.9, 4, "tablet"), muted: stamp(false, 1, "tablet") } };
  const m = mergeSaves(schema, a, b);
  assert.equal(m.settings.volume.value, 0.9);
  assert.equal(m.settings.muted.value, true);
});

test("custom strategy is used and receives clones", () => {
  const m = mergeSaves(schema, { motto: "hi" }, { motto: "hello" });
  assert.equal(m.motto, "hello");

  const mutating = defineSchema({
    box: {
      type: "custom",
      merge: (a, b) => {
        a.items.push("mutated");
        return a;
      },
    },
  });
  const saveA = { box: { items: ["x"] } };
  mergeSaves(mutating, saveA, { box: { items: ["y"] } });
  assert.deepEqual(saveA, { box: { items: ["x"] } });
});

test("inputs are never mutated and output shares no references", () => {
  const a = { progress: 1, achievements: ["a"], coinsEarned: { phone: 1 } };
  const b = { progress: 2, achievements: ["b"], coinsEarned: { tablet: 2 } };
  const snapshotA = JSON.stringify(a);
  const snapshotB = JSON.stringify(b);
  const m = mergeSaves(schema, a, b);
  m.achievements.push("zzz");
  m.coinsEarned.phone = 999;
  assert.equal(JSON.stringify(a), snapshotA);
  assert.equal(JSON.stringify(b), snapshotB);
});

test("missing fields and null saves", () => {
  assert.deepEqual(mergeSaves(schema, null, { progress: 4 }), { progress: 4 });
  assert.deepEqual(mergeSaves(schema, { progress: 4 }, undefined), { progress: 4 });
  assert.deepEqual(mergeSaves(schema, null, null), {});
  const m = mergeSaves(schema, { progress: null }, { progress: 4 });
  assert.equal(m.progress, 4);
});

test("unknown fields: merged convergently by default, flagged in explanation", () => {
  const a = { progress: 1, futureField: { x: 1, list: [1, 2] }, note: "aaa" };
  const b = { progress: 2, futureField: { y: 2, list: [2, 3] }, note: "bbb" };
  const { merged, decisions } = explainMerge(schema, a, b);
  assert.deepEqual(merged.futureField, { list: [1, 2, 3], x: 1, y: 2 });
  assert.equal(merged.note, "bbb"); // deterministic tie-break
  assert.deepEqual(mergeSaves(schema, b, a), merged);
  const noteDecision = decisions.find((d) => d.path === "note");
  assert.equal(noteDecision.strategy, "unknown");
  assert.equal(noteDecision.conflict, true);
  assert.match(noteDecision.reason, /declare this field/);
});

test("unknownFields: 'error' throws and names the fields", () => {
  const strict = defineSchema({ progress: "max" }, { unknownFields: "error" });
  assert.throws(() => mergeSaves(strict, { progress: 1, extra: 2 }, { progress: 2 }), /extra/);
  assert.deepEqual(mergeSaves(strict, { progress: 1 }, { progress: 2 }), { progress: 2 });
});

test("explainMerge reports every field; formatExplanation renders it", () => {
  const { merged, decisions } = explainMerge(
    schema,
    { progress: 8, achievements: ["a"] },
    { progress: 5, achievements: ["b"] },
  );
  assert.equal(merged.progress, 8);
  const progress = decisions.find((d) => d.path === "progress");
  assert.equal(progress.strategy, "max");
  assert.equal(progress.conflict, true);
  assert.match(progress.reason, /higher value/);
  const text = formatExplanation(decisions);
  assert.match(text, /progress \[max\] 8 vs 5 -> 8/);
});

test("invalid data for a strategy throws a clear error", () => {
  assert.throws(() => mergeSaves(schema, { progress: "high" }, { progress: 1 }), /finite number/);
  assert.throws(
    () => mergeSaves(schema, { coinsEarned: { phone: -5 } }, { coinsEarned: {} }),
    />= 0/,
  );
  assert.throws(() => defineSchema({ x: "nope" }), /unknown strategy/);
  assert.throws(() => defineSchema({ x: { type: "appendLog", cap: 0 } }), /positive integer/);
});

test("schemaFromJSON accepts flat and wrapped forms, rejects custom", () => {
  const flat = schemaFromJSON({ progress: "max" });
  assert.equal(mergeSaves(flat, { progress: 1 }, { progress: 2 }).progress, 2);
  const wrapped = schemaFromJSON({
    fields: { settings: { type: "nested", schema: { volume: "lww" } } },
    unknownFields: "error",
  });
  assert.throws(() => mergeSaves(wrapped, { nope: 1 }, {}), /nope/);
  assert.throws(() => schemaFromJSON({ x: { type: "custom" } }), /cannot be expressed/);
});

/**
 * The regression this library exists for.
 *
 * A whole-save "keep the higher total score" merge loses progress when
 * the player spends currency: the newer save's balance (and therefore
 * its total) drops, so the older cloud save wins and the purchase —
 * and everything after it — is rolled back.
 */
test("regression: spending coins must not let an old save roll back progress", () => {
  const gameSchema = defineSchema({
    progress: "max",
    coinsEarned: "counter",
    coinsSpent: "counter",
    achievements: "union",
  });
  const balance = (s) => totalCounter(s.coinsEarned) - totalCounter(s.coinsSpent);

  // Cloud: older save, level 5, 100 coins unspent.
  const cloudOld = {
    progress: 5,
    coinsEarned: { phone: 100 },
    coinsSpent: { phone: 0 },
    achievements: ["first-win"],
  };
  // Local: newer save, level 8, spent 80 of the 100 coins on an upgrade.
  const localNew = {
    progress: 8,
    coinsEarned: { phone: 100 },
    coinsSpent: { phone: 80 },
    achievements: ["first-win", "big-spender"],
  };

  // The old whole-save heuristic (score = progress*10 + balance) would
  // pick the stale cloud save: 50+100=150 beats 80+20=100.
  const score = (s) => s.progress * 10 + balance(s);
  assert.ok(score(cloudOld) > score(localNew), "precondition: score heuristic picks the old save");

  const merged = mergeSaves(gameSchema, localNew, cloudOld);
  assert.equal(merged.progress, 8, "newer progress survives");
  assert.equal(balance(merged), 20, "the purchase is not refunded by the merge");
  assert.deepEqual(merged.achievements, ["big-spender", "first-win"]);
  assert.deepEqual(mergeSaves(gameSchema, cloudOld, localNew), merged);
});

test("regression variant: coins as lww + progress as max", () => {
  const s = defineSchema({ progress: "max", coins: "lww" });
  const cloudOld = { progress: 5, coins: stamp(100, 1, "phone") };
  const localNew = { progress: 8, coins: stamp(20, 2, "phone") };
  const merged = mergeSaves(s, cloudOld, localNew);
  assert.equal(merged.progress, 8);
  assert.equal(merged.coins.value, 20);
});

test("prototype-named keys are data: __proto__ device ids and fields round-trip", () => {
  // A device literally named "__proto__" (e.g. from a JSON save) must not
  // be silently dropped by counter increment/merge.
  const inc = incrementCounter(null, "__proto__", 5);
  assert.equal(Object.prototype.hasOwnProperty.call(inc, "__proto__"), true);
  assert.equal(totalCounter(inc), 5);
  assert.equal(JSON.stringify(inc), '{"__proto__":5}');
  assert.equal(totalCounter(incrementCounter(inc, "__proto__", 2)), 7);

  const counterSchema = defineSchema({ coins: "counter" });
  const a = JSON.parse('{"coins":{"__proto__":5,"phone":1}}');
  const b = { coins: { phone: 2 } };
  const merged = mergeSaves(counterSchema, a, b);
  assert.equal(JSON.stringify(merged), '{"coins":{"__proto__":5,"phone":2}}');
  assert.equal(totalCounter(merged.coins), 7);
  assert.deepEqual(mergeSaves(counterSchema, b, a), merged);
  assert.equal(Object.getPrototypeOf(merged.coins), Object.prototype);

  // A declared field named "__proto__", absent on one side.
  const protoSchema = defineSchema(JSON.parse('{"__proto__":"max","x":"max"}'));
  assert.deepEqual(Object.keys(protoSchema.fields).sort(), ["__proto__", "x"]);
  const m2 = mergeSaves(protoSchema, { x: 1 }, JSON.parse('{"__proto__":7,"x":2}'));
  assert.equal(JSON.stringify(m2), '{"__proto__":7,"x":2}');
});

test("undeclared __proto__/toString fields are kept, not read from the prototype", () => {
  const s = defineSchema({ x: "max" });
  const a = JSON.parse('{"x":1,"__proto__":{"polluted":1},"toString":"aaa"}');
  const b = { x: 2, toString: "bbb" };
  const merged = mergeSaves(s, a, b);
  assert.equal(merged.x, 2);
  assert.equal(merged.toString, "bbb");
  assert.deepEqual(merged["__proto__"], { polluted: 1 });
  assert.equal({}.polluted, undefined, "Object.prototype must not be polluted");
  assert.equal(JSON.stringify(mergeSaves(s, b, a)), JSON.stringify(merged));
});

test("lww: malformed stamps from JSON (negative clock, empty deviceId) are rejected", () => {
  const s = defineSchema({ name: "lww" });
  const good = { name: stamp("a", 1, "phone") };
  assert.throws(() => mergeSaves(s, good, { name: { value: "b", clock: -1, deviceId: "pc" } }), /lww/);
  assert.throws(() => mergeSaves(s, good, { name: { value: "b", clock: 2, deviceId: "" } }), /lww/);
});

test("appendLog rejects non-finite id/ts/clock instead of breaking convergence", () => {
  const s = defineSchema({ log: "appendLog" });
  // A NaN ts used to make the sort comparator return NaN, so the merged
  // entry order depended on which save was passed first.
  assert.throws(
    () => mergeSaves(s, { log: [{ id: "a", ts: NaN }] }, { log: [{ id: "b", ts: 1 }] }),
    /invalid "ts"/,
  );
  assert.throws(
    () => mergeSaves(s, { log: [{ id: "a", clock: Infinity }] }, { log: [] }),
    /invalid "clock"/,
  );
  assert.throws(
    () => mergeSaves(s, { log: [{ id: NaN, ts: 1 }] }, { log: [] }),
    /finite-number "id"/,
  );
  // Entries without ts/clock still merge and order by id.
  const merged = mergeSaves(s, { log: [{ id: "b" }] }, { log: [{ id: "a" }] });
  assert.deepEqual(merged.log.map((e) => e.id), ["a", "b"]);
});

test("incrementCounter rejects a counter that already holds invalid counts", () => {
  assert.throws(() => incrementCounter({ dev: -5 }, "dev", 1), /invalid count/);
  assert.throws(() => incrementCounter({ dev: NaN }, "dev", 1), /invalid count/);
  assert.throws(() => incrementCounter({ other: -1 }, "dev", 1), /invalid count/);
  assert.deepEqual(incrementCounter({ dev: 2 }, "dev", 3), { dev: 5 });
});

test("union/unknown merges stay commutative for NaN, Infinity and -0", () => {
  // stableStringify used to collapse NaN/Infinity to "null" and -0 to
  // "0", so de-duplication kept whichever side came first.
  const s = defineSchema({ items: "union" });
  const ab = mergeSaves(s, { items: [null] }, { items: [NaN] }).items;
  const ba = mergeSaves(s, { items: [NaN] }, { items: [null] }).items;
  assert.equal(ab.length, 2);
  assert.deepEqual(ab, ba);
  const zerosAB = mergeSaves(s, { items: [-0] }, { items: [0] }).items;
  const zerosBA = mergeSaves(s, { items: [0] }, { items: [-0] }).items;
  assert.equal(zerosAB.length, 2);
  assert.ok(Object.is(zerosAB[0], -0) && Object.is(zerosBA[0], -0));
  const inf = mergeSaves(s, { items: [Infinity, NaN] }, { items: [1, -Infinity] }).items;
  assert.deepEqual(inf, [-Infinity, 1, Infinity, NaN]);
  const empty = defineSchema({});
  assert.deepEqual(
    mergeSaves(empty, { x: NaN }, { x: null }),
    mergeSaves(empty, { x: null }, { x: NaN }),
  );
});

test("totalCounter rejects corrupt counts instead of poisoning the total", () => {
  assert.throws(() => totalCounter({ a: NaN }), TypeError);
  assert.throws(() => totalCounter({ a: -5, b: 3 }), TypeError);
  assert.throws(() => totalCounter({ a: "3", b: 1 }), TypeError);
  assert.equal(totalCounter({ a: 2, b: 3 }), 5);
  assert.equal(totalCounter(null), 0);
});
