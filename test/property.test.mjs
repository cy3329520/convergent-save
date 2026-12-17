import { test } from "node:test";
import assert from "node:assert/strict";
import { defineSchema, mergeSaves, stamp } from "../dist/index.js";

/**
 * Property tests: for random saves, merging must be
 *   commutative  merge(a, b) == merge(b, a)
 *   associative  merge(merge(a, b), c) == merge(a, merge(b, c))
 *   idempotent   merge(a, a) == a   (for already-normalized saves)
 * These three properties are what make sync order irrelevant.
 */

const schema = defineSchema({
  progress: "max",
  bestTimeMs: "min",
  coinsEarned: "counter",
  coinsSpent: "counter",
  achievements: "union",
  levels: "union",
  playerName: "lww",
  history: { type: "appendLog", cap: 5 },
  settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
  motto: {
    type: "custom",
    merge: (a, b) => (a.length !== b.length ? (a.length > b.length ? a : b) : a >= b ? a : b),
  },
});

// Deterministic PRNG (mulberry32) so failures reproduce exactly.
function rng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const DEVICES = ["phone", "tablet", "desktop"];
const ACHIEVEMENTS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
const NAMES = ["tare", "kera", "player-one", "x"];
const MOTTOS = ["go", "go go", "never give up", "gg", "one more run"];

function randomSave(rand) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (n) => Math.floor(rand() * n);
  const counter = () => {
    const c = {};
    for (const d of DEVICES) if (rand() < 0.7) c[d] = int(200);
    return c;
  };
  const subset = (arr) => arr.filter(() => rand() < 0.5).sort();
  const log = [];
  const logSize = int(6);
  for (let i = 0; i < logSize; i++) {
    const device = pick(DEVICES);
    const ts = int(10);
    log.push({ id: `${device}-${ts}`, ts, event: pick(["win", "buy", "start"]) });
  }
  // Normalize the log (unique ids, sorted, capped) so merge(a, a) == a
  // is a meaningful idempotence check rather than a normalization check.
  const byId = new Map();
  for (const e of log) if (!byId.has(e.id)) byId.set(e.id, e);
  const history = [...byId.values()]
    .sort((x, y) => x.ts - y.ts || (x.id < y.id ? -1 : 1))
    .slice(-5);

  return {
    progress: int(50),
    bestTimeMs: 1000 + int(120000),
    coinsEarned: counter(),
    coinsSpent: counter(),
    achievements: subset(ACHIEVEMENTS),
    levels: [...new Set(Array.from({ length: int(8) }, () => int(20)))].sort((x, y) => x - y),
    playerName: stamp(pick(NAMES), int(10), pick(DEVICES)),
    history,
    settings: {
      volume: stamp(Math.round(rand() * 10) / 10, int(10), pick(DEVICES)),
      muted: stamp(rand() < 0.5, int(10), pick(DEVICES)),
    },
    motto: pick(MOTTOS),
  };
}

test("merge is commutative, associative and idempotent (300 random triples)", () => {
  const rand = rng(0xc0ffee);
  for (let i = 0; i < 300; i++) {
    const a = randomSave(rand);
    const b = randomSave(rand);
    const c = randomSave(rand);

    assert.deepEqual(
      mergeSaves(schema, a, b),
      mergeSaves(schema, b, a),
      `commutativity failed at iteration ${i}`,
    );
    assert.deepEqual(
      mergeSaves(schema, mergeSaves(schema, a, b), c),
      mergeSaves(schema, a, mergeSaves(schema, b, c)),
      `associativity failed at iteration ${i}`,
    );
    assert.deepEqual(
      mergeSaves(schema, a, a),
      a,
      `idempotence failed at iteration ${i}`,
    );
    // Re-merging an already-merged result with any input is a no-op.
    const ab = mergeSaves(schema, a, b);
    assert.deepEqual(mergeSaves(schema, ab, a), ab, `absorption failed at iteration ${i}`);
    assert.deepEqual(mergeSaves(schema, ab, b), ab, `absorption failed at iteration ${i}`);
  }
});

test("unknown fields also converge (100 random triples)", () => {
  const rand = rng(1234);
  const s = defineSchema({ progress: "max" }); // everything else undeclared
  const randomUnknown = () => ({
    progress: Math.floor(rand() * 10),
    note: ["aaa", "bbb", "ccc"][Math.floor(rand() * 3)],
    bag: { x: Math.floor(rand() * 5), items: [Math.floor(rand() * 5)] },
    tags: [["a"], ["b"], ["a", "c"]][Math.floor(rand() * 3)],
  });
  for (let i = 0; i < 100; i++) {
    const a = randomUnknown();
    const b = randomUnknown();
    const c = randomUnknown();
    assert.deepEqual(mergeSaves(s, a, b), mergeSaves(s, b, a));
    assert.deepEqual(
      mergeSaves(s, mergeSaves(s, a, b), c),
      mergeSaves(s, a, mergeSaves(s, b, c)),
    );
  }
});
