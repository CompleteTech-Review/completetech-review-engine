# Migration index uniqueness comparison

`compareMigrationIndexUniqueness` is an offline comparison over caller-normalized
before and after PostgreSQL index inventories. It reports only an explicit loss
of uniqueness (`unique: true` to `unique: false`) on a retained standalone index
with matching qualified identity (`schema`, `table`, `name`), matching ordered
`keyDefinitions` and matching partial-index `predicate` identity.

The helper does not connect to a database, parse or execute SQL, inspect live
data, or assert that duplicate rows exist. It preserves both the `beforeSource`
and `afterSource` coordinates on each finding and omits raw key expressions and
predicate text from every diagnostic.

## Separation from other index checks

- Indexes removed from the after inventory or added only in the after inventory
  are ignored here; ordinary index removals are handled by
  `compareMigrationIndexRemovals`.
- Indexes whose ordered `keyDefinitions` changed (reordered, replaced or
  shortened) or whose partial-index `predicate` changed are not reported as
  uniqueness loss on the same retained definition.
- Indexes marked `valid: false` on either side are excluded here; invalid or
  unready index transitions are handled by `compareMigrationIndexAvailability`.
- Indexes marked `constraintBacked: true` on either side are excluded because
  constraint-backed uniqueness is handled separately.
- Restored uniqueness (`false` to `true`) and unchanged uniqueness states are
  silent.

## Supported inputs, limits and evidence level

- Each inventory side is bounded to 10,000 entries.
- Identifiers and key tokens are bounded to 256 characters, `keyDefinitions` to
  64 entries per index, `predicate` strings to 1,024 characters and source paths
  to 512 safe relative path characters with positive safe integer line numbers.
- Incomplete inventories (`complete: false` on either side) emit
  `index-uniqueness-inventory-incomplete` and suppress transition findings.
- Missing required metadata or invalid field values emit
  `index-uniqueness-inconclusive` with `reason: 'missing-metadata'`.
- Conflicting duplicate `(schema, table, name)` entries on the same side emit
  `index-uniqueness-inconclusive` with `reason: 'ambiguous-duplicate'` and
  suppress findings for that identity without blocking unrelated indexes.
  Identical duplicate entries collapse cleanly.
- Output ordering is deterministic across input permutations.
- Every result reports `validatorVersion: '1.0.0'` and
  `maxEvidenceLevel: 'static_tool'`.

This module is internal to `@ctr/evidence`; it does not change package exports,
runtime execution or publication behavior.
