# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- `syncSave` no longer reports `"empty"` when one side failed to load
  and the other was empty — that hid the failure from status-only
  callers; it is `"partial"` (both-loaded-and-empty stays `"empty"`).
  Stored values that are valid JSON but not a save object (array,
  number, string) now reject in `load()` like corrupt JSON, so the
  other side still syncs instead of the whole sync throwing in merge.

- `union` (and undeclared-field) merges are commutative again for
  `NaN`, `Infinity` and `-0`: the internal stable stringify collapsed
  `NaN`/`Infinity` to `"null"` and `-0` to `"0"`, so de-duplication
  kept whichever of `[null]`/`[NaN]` came first and `merge(a, b)`
  disagreed with `merge(b, a)`. Numbers now get distinct tags and a
  total order (`-Infinity < finite < Infinity < NaN`, `-0 < 0`).

- `appendLog` now rejects entries with a non-finite `id`, `ts` or
  `clock`: a `NaN` timestamp made the sort comparator return `NaN`, so
  merged entry order depended on argument order and the merge stopped
  converging. `incrementCounter` likewise rejects a counter that
  already holds negative/`NaN` counts instead of propagating them
  (merge already validated counts; the helper did not).

- Keys named `__proto__`, `constructor`, `toString`, etc. are now treated
  as ordinary data everywhere: a counter device id, a declared schema
  field, or an undeclared save field with such a name previously was
  silently dropped (or read back as an inherited `Object.prototype`
  member) instead of round-tripping through the merge.

- `npm test` now works on Node 18/20: the quoted glob in the test script
  relied on Node 21+ test-runner globbing, so CI failed on 18/20 while
  passing on 22. The shell expands the pattern instead.

## [0.1.0] - 2026-12-17

### Added

- Core merge engine: `defineSchema`, `mergeSaves`, `explainMerge`,
  `formatExplanation`, `schemaFromJSON`.
- Field strategies: `max`, `min`, `counter` (per-device G-Counter with
  `incrementCounter`/`totalCounter`), `union`, `lww` (Lamport clock +
  deviceId tie-break, `stamp`/`nextStamp`), `appendLog` (id de-duplication,
  deterministic order, optional cap), `nested`, and `custom`.
- Undeclared-field handling: convergent merge by default with explanation
  flags, or `unknownFields: "error"`.
- Storage adapters (`convergent-save/adapters`): localStorage store,
  generic async KV store, and `syncSave()` load-merge-save flow that never
  overwrites a side that failed to load.
- CLI: `convergent-save merge|explain` over JSON save files with a JSON
  schema, `--out`, `--json`, documented exit codes.
- Property tests for commutativity, associativity and idempotence, plus a
  regression test for the "spending coins rolls back progress" bug.
- HTML5 game example and a single-file offline demo whose inline merge
  logic is test-verified against the library.
