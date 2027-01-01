# Migration index lookup prefix loss

`compareMigrationIndexLookupPrefixLoss` is an offline helper in `@ctr/evidence`
that measures whether an index migration removes the last matching ordinary
B-tree leading key prefix for explicitly supplied equality lookup patterns. It
follows adjacent internal evidence modules such as
`compareMigrationForeignKeyIndexCoverage` and
`compareMigrationIndexColumnOrder`.

## Matching rules

- Lookups are matched across complete `before` and `after` snapshots by exact,
  case-sensitive `(schema, table, id)` identity. Dropped and newly added
  lookups are ignored. Duplicate equality column names within a lookup are
  normalized to a distinct set.
- Only ordinary B-tree indexes are eligible (`method` omitted or
  case-insensitively `'btree'`). Non-B-tree access methods are ignored.
- A retained lookup is covered when some eligible B-tree index on the same
  `(schema, table)` contains all of the lookup's distinct equality columns in
  its leading key positions in any order. Trailing key columns after that
  prefix are allowed.
- Replacement by an equivalent renamed index and multiple alternative indexes
  preserve coverage and produce no diagnostic.
- `includedColumns` do not participate in leading prefix matching. A new
  unconstrained leading key or duplicate key columns within the leading prefix
  prevent a match.
- When a retained lookup had supporting coverage before and neither a definite
  supporting index nor an unknown index that could cover it after, the helper
  emits `index-lookup-prefix-lost` with sorted `beforeSupportingIndexes`,
  `afterSupportingIndexes` and `sources`.

## Unknown and incomplete inputs

- Incomplete inventories (`complete: false` on either side) emit
  `index-lookup-inventory-incomplete` and suppress loss and unknown diagnostics.
- Indexes marked `partial: true`, carrying a `predicate`, carrying non-empty
  `expressions`, marked `verified: false`, or missing `keyColumns` emit
  `index-lookup-prefix-unknown` when no definite ordinary B-tree index covers
  the lookup on the affected side and the index cannot be ruled out.
- Partial or unverified indexes whose known leading key columns definitely do
  not cover the lookup do not suppress a loss finding.
- Malformed, sparse, duplicate, conflicting or over-limit inputs throw errors
  instead of emitting partial results.

## Limitations, bounds and provenance

This helper runs offline on caller-normalized inventories. It does not execute
SQL, connect to a database, inspect query planner decisions, estimate row
selectivity, or make any latency or performance claims.

Each snapshot is bounded to 10,000 lookups and 10,000 indexes, column and
expression lists to 64 entries, identifiers to 256 characters, predicates to
1,024 characters, source coordinates to 100 unique normalized paths of at most
512 characters with positive integer line numbers, and output to 10,000
diagnostics. Results report `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`.

## Rollback

This module is internal to `@ctr/evidence` and does not register tools or change
public package exports. Rollback is a single revert of the new source file,
Vitest test file, architecture note and changeset.
