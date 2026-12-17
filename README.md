# convergent-save

**Merge local and cloud game saves field-by-field, convergently — instead of
picking one whole save and throwing the other away.**

Zero runtime dependencies. TypeScript, ESM, Node ≥ 18 and browsers.

[中文说明](README.zh-CN.md) · [Strategy guide](docs/strategies.md) ·
[Example](examples/html5-game/) · [Demo](demo/index.html)

## The bug this exists to fix

A common way to sync an HTML5 game's local save with a cloud save is to keep
whichever save has the higher total score. That breaks the moment a player
*spends* currency:

- Cloud save (older): level 5, 100 coins unspent → score 5×10 + 100 = **150**
- Local save (newer): level 8, spent 80 coins on an upgrade → score 8×10 + 20 = **100**

"Keep the higher score" rolls the player back to level 5, refunds the
purchase, and deletes everything they did after it. Whole-save
last-write-wins has the mirror-image problem: whichever device syncs last
silently erases progress made on the other.

convergent-save merges **per field**, with a strategy you declare for each
one: progress takes the max, coins are tracked as earned/spent counters,
achievements union, settings resolve by a Lamport-clock last-writer-wins.
Every built-in strategy is **commutative, associative and idempotent**, so
devices can sync in any order, any number of times — including retries after
a failed upload — and always converge on the same save. No server has to
arbitrate, and no wall-clock timestamp is trusted.

## 30-second start

```sh
npm install convergent-save
```

```ts
import { defineSchema, mergeSaves, incrementCounter, totalCounter, stamp }
  from "convergent-save";

const schema = defineSchema({
  progress: "max",            // highest level reached
  bestTimeMs: "min",          // fastest clear
  coinsEarned: "counter",     // per-device grow-only counter
  coinsSpent: "counter",      // balance = earned - spent
  achievements: "union",      // set union
  playerName: "lww",          // stamped last-writer-wins
  history: { type: "appendLog", cap: 100 },
  settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
});

const merged = mergeSaves(schema, localSave, cloudSave);
// mergeSaves(schema, cloudSave, localSave) gives the identical result.

const balance = totalCounter(merged.coinsEarned) - totalCounter(merged.coinsSpent);
```

Updating fields during gameplay:

```ts
save.coinsEarned = incrementCounter(save.coinsEarned, deviceId, 50);
save.coinsSpent  = incrementCounter(save.coinsSpent, deviceId, 80);
save.playerName  = stamp("new-name", save.playerName.clock + 1, deviceId);
```

Want to know *why* the merge produced what it did (for a sync-conflict UI,
or your own debugging)?

```ts
import { explainMerge, formatExplanation } from "convergent-save";

const { merged, decisions } = explainMerge(schema, localSave, cloudSave);
console.log(formatExplanation(decisions));
// ! progress [max] 8 vs 5 -> 8
//     kept higher value (8 > 5)
// ! coinsSpent [counter] {"phone":80} vs {"phone":0} -> {"phone":80}
//     per-device max; total 80 + 0 -> 80 (no increment is ever lost ...)
```

## Strategies

| Strategy | Use for | Merge rule |
|---|---|---|
| `"max"` | progress, high score, unlocked tier | higher number wins |
| `"min"` | best time, fewest deaths | lower number wins |
| `"counter"` | currency earned/spent, total kills, play count | per-device G-Counter: each device's count takes the max, totals add up without double-counting |
| `"union"` | achievements, unlocked levels, owned items | set union, de-duplicated, deterministically sorted |
| `"lww"` | player name, settings, current loadout | `{value, clock, deviceId}`; higher Lamport clock wins, deviceId breaks ties |
| `"appendLog"` | history, event log, chat | union by entry `id`, deterministic order, optional `cap` |
| `"nested"` | grouped fields | recurse with a sub-schema |
| `"custom"` | anything else | your function — keep it commutative/associative/idempotent to preserve convergence |

Fields present in a save but **not declared** in the schema are merged
convergently by default (objects recursively, arrays as a union, conflicting
scalars by a deterministic tie-break) and flagged in `explainMerge()` —
nothing is silently dropped, but declare every field you care about. Pass
`defineSchema(fields, { unknownFields: "error" })` to throw instead, which
is handy in development to catch schema drift.

See [docs/strategies.md](docs/strategies.md) for when to use each strategy,
when *not* to, and how to model tricky fields (deletions, balances,
inventories with quantities).

## Syncing local + cloud

`convergent-save/adapters` provides storage adapters and the full
load → merge → save flow:

```ts
import { createLocalStorageStore, createAsyncKVStore, syncSave }
  from "convergent-save/adapters";

const local = createLocalStorageStore("my-game-save");        // localStorage
const cloud = createAsyncKVStore(myCloudKV, "my-game-save");  // any async KV

const result = await syncSave({ schema, local, cloud });
if (result.status !== "ok") {
  // result.errors says which side failed and how. A side that failed to
  // load is never overwritten; the other side still keeps the merge.
}
```

Failure semantics are the point: if the cloud fails to load, local progress
is kept and the cloud is left untouched (its real contents are unknown —
overwriting it could destroy newer progress). Retry later; convergence
makes retries safe.

## CLI

Merge two JSON save files, or explain a merge, using a JSON schema:

```sh
npx convergent-save merge save-local.json save-cloud.json --schema schema.json
npx convergent-save explain save-local.json save-cloud.json --schema schema.json
npx convergent-save explain a.json b.json --schema schema.json --json
```

Try it on the bundled example:

```sh
node bin/convergent-save.mjs explain \
  examples/html5-game/save-local.json \
  examples/html5-game/save-cloud.json \
  --schema examples/html5-game/schema.json
```

Exit codes: `0` success, `1` runtime error (missing/corrupt file, save
doesn't fit the schema), `2` usage error.

## How is this different from…

- **Whole-save last-write-wins / highest-score-wins** — picks one save and
  discards the other. convergent-save keeps the best of both, per field,
  and the result doesn't depend on sync order or device clocks.
- **General CRDT libraries (Automerge, Yjs, …)** — excellent for real-time
  collaborative documents, but they bring a document model, operation
  history and a much larger footprint. A game save is a small JSON object
  synced occasionally; convergent-save is a schema and a pure function over
  plain JSON you already have. If you need collaborative editing, use a
  real CRDT library.
- **Hand-rolled `Math.max` per field** — works until counters double-count,
  sets duplicate, logs interleave differently per device, and a settings
  field needs a tie-break. That's exactly the set of cases covered here,
  with property tests (commutativity/associativity/idempotence over random
  saves) keeping them honest.

## Limitations (honest list)

- **Not a general CRDT.** No operation history, no causal tracking beyond
  what the strategies encode. Fields that need true concurrent-edit
  semantics (free text, ordered lists with moves) are out of scope.
- **No deletion semantics by default.** `"union"` and `"appendLog"` only
  grow. Model a deletion as data (e.g. an lww tombstone, or a
  `removedItems` union) — see the strategy guide.
- **Does not stop cheating.** A player who edits their local save can
  inflate counters and progress, and the merge will faithfully keep the
  inflated values. Validate on a server if that matters.
- **Save data must be JSON-serializable**, and each device needs a stable,
  unique `deviceId` for counters and lww tie-breaks.
- **`"custom"` strategies are on you.** If your function isn't commutative,
  associative and idempotent, neither is your merge.

## Roadmap

- Inventory strategy (per-item counters with quantities)
- Tombstone helper for deletions in union/log fields
- Optional schema versioning/migration helper for save-format changes
- More adapters (IndexedDB) if there's demand

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
Bug reports with two conflicting save JSON files and the schema that merged
them wrong are gold: they become regression tests.

## License

MIT © 2026 cy3329520
