# Contributing

Thanks for considering a contribution. This is a small, focused library:
convergent merging of JSON saves. Changes that keep it small, dependency-free
and provably convergent are the most welcome.

## Development

```sh
npm install
npm test        # builds, then runs the node:test suite
npm run build   # tsc -> dist/
```

Node ≥ 18. The only devDependency is TypeScript; please don't add runtime
dependencies.

## Ground rules

- **Convergence is the product.** Any new strategy or behavior change must
  be commutative, associative and idempotent, with property tests to prove
  it (see `test/property.test.mjs`).
- **Regression tests for bugs.** A bug report with two conflicting save
  JSON files + schema is ideal; the fix should land with a test using them.
- **No silent data loss.** If a change can drop a field or a value, it must
  be explicit in the API and visible in `explainMerge()` output.
- Keep the public API surface small; prefer documenting a modeling pattern
  in `docs/strategies.md` over adding a new strategy.
- Update `CHANGELOG.md` under `[Unreleased]` for user-visible changes.

## Reporting bugs

Use the bug issue template. Include: the schema, both save JSON files
(redact anything personal), the merged result you got, and the result you
expected. Minimal reproductions get fixed fastest.

## Code of conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
