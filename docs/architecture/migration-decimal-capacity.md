# Migration decimal capacity

`compareMigrationDecimalCapacity` compares caller-normalized, complete
inventories of fixed decimal columns and stays internal to `@ctr/evidence`. It
matches exact, case-sensitive schema, table and column identities across both
inventories and inspects only retained columns. Columns present on only one
side are ignored; dropped and added columns belong to the existing migration
column comparator.

For each retained column, the helper computes integral digit capacity as
`precision - scale` and compares both dimensions independently:

- `reduced-decimal-integral-capacity` is emitted when `precision - scale`
  decreases, even if total `precision` stays constant or grows.
- `reduced-decimal-scale` is emitted when `scale` decreases, even if total
  `precision` grows.
- When both dimensions shrink on the same column, both diagnostics are emitted
  in deterministic order (integral capacity, then scale).
- Pure widening and exact equality emit no diagnostic.

Only caller-normalized entries with `type: 'fixed-decimal'`, an explicit
positive safe integer `precision`, and an explicit nonnegative safe integer
`scale` with `scale <= precision` are accepted. Unbounded decimal types,
missing or incomplete precision/scale metadata, and unrelated type conversions
throw instead of being guessed or coerced.

## Input limits and determinism

Both inventories must be complete (`complete: true`). Incomplete, malformed,
duplicate or oversized input throws. Each inventory is limited to 10,000
columns; schema, table and column identifiers are limited to 256 characters
without ASCII control characters; source references are limited to 100 unique
path and line pairs, with relative paths of at most 512 characters matching
`[A-Za-z0-9_./-]+` (no empty, `.` or `..` segments) and positive safe integer
line numbers. Diagnostics are ordered by exact column identity (and integral
capacity before scale for the same column), and each diagnostic carries the
sorted source references. Inputs are not mutated and the helper performs no I/O.

## Evidence ceiling and scope

The caller supplies normalized inventories and migration source references and
remains responsible for their accuracy, completeness and relevance. This helper
does not parse SQL, execute migrations, inspect stored data, predict actual
value truncation or claim migration safety. Provenance records a maximum
evidence level of `static_tool`; it does not prove that any tool ran. This
standalone helper is not wired into shared package exports, sandbox activation,
manifests or UI.
