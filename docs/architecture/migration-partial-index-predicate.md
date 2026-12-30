# Migration partial index predicate comparison

`compareMigrationPartialIndexPredicates` is an internal offline comparison over
caller-normalized before and after PostgreSQL index inventories. It tracks
changes in partial index row coverage for retained indexes without connecting to
a database, parsing SQL, executing migrations, or inferring predicate
implication, query performance, or uniqueness violations.

## Input contract

The caller supplies:

- `before` and `after` inventories, each with a boolean `complete` flag and an
  `indexes` array (up to 10,000 entries per side).
- Each index entry carries optional qualified identity fields (`schema`,
  `table`, `name`), an optional boolean `unique` flag, and a caller-normalized
  `predicate` state:
  - `{ kind: 'unrestricted' }` — known to cover all rows (no filter predicate).
  - `{ kind: 'filtered', predicateId: string }` — known filtered index with a
    stable caller-normalized predicate identity (non-empty trimmed string, at
    most 256 characters, no control characters).
  - `{ kind: 'unknown' }` (or omitted/malformed) — predicate metadata is
    unavailable.
- `sources`: 1 to 100 validated migration source coordinates (`path`, `line`),
  canonically sorted and rejected on duplicates or traversal segments.

Indexes are keyed by their exact `(schema, table, name)` tuple, so identically
named indexes on different tables or in different schemas are isolated.

## Diagnostics

When both inventories are complete and a retained index is unambiguously
resolved on both sides:

- `unrestricted` to `filtered` emits `index-filter-added` with
  `afterPredicateId`.
- `filtered` to `filtered` with a different `predicateId` emits
  `index-filter-replaced` with `beforePredicateId` and `afterPredicateId`.
- `filtered` to `unrestricted` emits `index-filter-removed` with
  `beforePredicateId`.

Each transition diagnostic carries `beforeUnique` and/or `afterUnique` when
supplied as booleans on the corresponding side, plus the canonically sorted
`sources`. Raw SQL and unrecognized extra input fields are never emitted.

Equivalent predicate identities (`filtered(id)` to `filtered(id)`), unchanged
unrestricted indexes, and indexes present on only one side are silent.

Incomplete inventories emit `partial-index-inventory-incomplete` (`before`,
`after`, or `both`) and suppress all transition diagnostics. Missing identity
fields, missing or `unknown` predicate metadata, and conflicting duplicate
entries (differing in predicate state or uniqueness flag) emit
`partial-index-inconclusive` diagnostics and suppress only the affected scope
without blocking unrelated resolved indexes. Identical duplicate entries
collapse cleanly.

## Evidence level and limits

Every result reports `provenance.maxEvidenceLevel: 'static_tool'` and
`validatorVersion: '1.0.0'`.

- The helper does not parse SQL or normalize predicates; callers are responsible
  for producing stable `predicateId` values.
- It does not infer whether one predicate implies, narrows, or widens another.
- It does not predict query plan selection, index usage, or performance impact.
- It does not determine whether existing or future rows violate a unique index.
