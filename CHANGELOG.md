# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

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
