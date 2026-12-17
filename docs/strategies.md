# Strategy guide

How to choose a merge strategy per field, and how to model the fields that
don't fit neatly. Every built-in strategy is commutative, associative and
idempotent; the modeling advice below is about preserving *meaning*, not
just convergence.

## Quick picker

| Your field looks like… | Strategy |
|---|---|
| "Highest ever" number (level, score, tier) | `max` |
| "Lowest ever" number (best time, fewest deaths) | `min` |
| A total that only grows (earned, kills, plays) | `counter` |
| A balance that goes up and down | two `counter`s (earned/spent), derive the balance |
| A set of things owned/unlocked/achieved | `union` |
| A single current value (name, setting, loadout) | `lww` |
| A list of events that happened | `appendLog` |
| A group of fields | `nested` |
| Anything else | `custom` (keep it convergent) |

## `max` / `min`

Use when one direction is unambiguously "more progress". Don't use `max`
for a value that can legitimately decrease — current HP, remaining lives,
a countdown. Those are either `lww` (the latest state) or shouldn't be
synced at all. A `null` is treated as "unset" and loses to any number;
a missing field loses to a present one.

## `counter` (per-device G-Counter)

A counter is `{ deviceId: count }`. Merging takes the max per device, so
increments from different devices add up, and re-syncing the same save
never double-counts. Use `incrementCounter(counter, deviceId, amount)` to
update and `totalCounter(counter)` to read.

Counters only grow — that's what makes them converge. So:

- **Balances**: never store a balance directly. Store `coinsEarned` and
  `coinsSpent` counters; balance is the difference. This is the fix for
  the "spending rolls back progress" bug: spending grows `coinsSpent`,
  which no stale save can undo.
- **Quantities consumed**: same pattern (`potionsFound` / `potionsUsed`).
- Each device must have a **stable, unique deviceId**. If a device
  reinstalls and gets a new id, its old counts remain under the old id —
  totals stay correct, the map just grows by one entry.

## `union`

Set union for achievements, unlocks, owned cosmetics, completed quest ids.
Output is de-duplicated and deterministically sorted (numbers numerically,
strings lexicographically), so equal sets always serialize identically.

Unions only grow. If players can *lose* or *remove* things:

- Model removal as its own union: `ownedItems` minus `removedItems`,
  computed at read time.
- Or make membership an `lww` per item inside a `nested`/custom structure
  if removals are frequent and ordering matters.

Don't use `union` for ordered lists where position means something
(a playlist, a build order) — use `appendLog` or `lww` for the whole list.

## `lww` (Lamport-clock last-writer-wins)

For a single current value where the latest write should win: player name,
volume, equipped loadout, current chapter. Values are wrapped with
`stamp(value, clock, deviceId)`; use `nextStamp(prev, value, deviceId)`
for each local write so the clock always moves past everything you've seen
(including values merged in from other devices).

- The clock is a **Lamport clock, not wall time** — device clocks skew,
  and a phone set an hour ahead would win every conflict forever.
- Equal clocks (concurrent writes) break ties by `deviceId`, then by a
  deterministic value comparison. The loser is discarded: that's the
  semantics you chose. If losing either write is unacceptable, the field
  isn't really lww — it's a counter, a union, or a log.
- Deletion: stamp a tombstone, e.g. `stamp(null, clock, deviceId)`, and
  treat `value === null` as deleted at read time. A missing field means
  "never written", which is different from "deleted".

## `appendLog`

For history/events: union by entry `id`, sorted by `(ts, id)` (or
`(clock, id)`), optional `cap` keeping the latest N entries. Entries are
immutable facts — give each a unique id at creation time (e.g.
`deviceId + "-" + sequence`), and never edit an entry after writing it.
If the same id arrives with different payloads, a deterministic winner is
kept so merge order can't change the result, but that's a bug in your
id generation, not a feature to rely on.

`cap` is safe for convergence (keeping the top-N of a union is
associative), but capped-away entries are gone: don't cap a log you need
for auditing or for deriving state.

## `nested`

Groups fields so each sub-field merges by its own strategy — settings are
the classic case (volume from the tablet, mute from the phone, both kept).
Nesting also scopes `unknownFields` policy per group.

## `custom`

Your function receives deep clones of both values plus `{ path }`. To keep
the overall merge convergent it must be commutative, associative and
idempotent — the property tests in `test/property.test.mjs` show the shape
of test to write for your own function. Good custom strategies: "longer
string wins, ties lexicographic", per-key max over a map (that's how an
inventory with quantities can be modeled today), interval union, etc.

## Undeclared fields

By default (`unknownFields: "merge"`), fields not in the schema still
merge convergently: objects recursively, arrays as a union, conflicting
scalars by deterministic tie-break — and `explainMerge()` flags them so
you notice. This protects forward compatibility (a newer game version's
new field survives a sync through an older version). But a conflicting
scalar keeps only one value, arbitrarily. Declare every field you care
about, and consider `unknownFields: "error"` in development builds.

## Modeling checklist

1. Every field declared? Run with `unknownFields: "error"` in dev.
2. Balances split into earned/spent counters?
3. Every device has a stable unique `deviceId`?
4. lww clocks advanced with `nextStamp` after every merge?
5. Log entry ids unique and entries immutable?
6. Deletions modeled as tombstones/removal-sets, not field removal?
7. Anything a cheater can inflate validated server-side, if it matters?
