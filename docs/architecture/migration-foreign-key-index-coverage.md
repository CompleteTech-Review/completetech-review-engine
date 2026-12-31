# Migration foreign key index coverage

`compareMigrationForeignKeyIndexCoverage` is an offline DataGuard helper over
caller-normalized, complete before and after inventories of foreign keys and
lookup indexes. It checks whether retained foreign keys on the referencing table
lose all supporting ordinary equality-lookup indexes. The helper performs no
database calls, does not parse or execute SQL, does not inspect query plans, and
makes no claim about measured performance.

## Supported subset

- Foreign keys are matched across snapshots by exact, case-sensitive
  `(schema, table, constraint)` identity. Dropped and newly added foreign keys
  are ignored. Identical table, constraint and index names in different schemas
  are tracked independently.
- An ordinary index supports a foreign key when it resides on the same
  `(schema, table)`, is not marked partial (`partial: true`), has no expression
  markers (`expressions`), is not marked unverified (`verified: false`), and
  contains all foreign key source columns in the leading key positions in any
  order. Trailing extra key columns after the leading prefix are allowed.
- Replacement indexes under a different name preserve coverage and produce no
  diagnostic.
- `includedColumns` are excluded from coverage matching. An index with an
  unrelated leading key column or only a subset of a composite foreign key's
  columns does not count as supporting coverage.
- When a retained foreign key had supporting coverage before and neither a
  definite supporting index nor an uncertain index that could cover it after,
  the helper emits `foreign-key-index-coverage-lost` with sorted
  `beforeSupportingIndexes`, `afterSupportingIndexes` and `sources`.

## Uncertain and incomplete inputs

- Incomplete inventories (`complete: false` on either side) emit
  `foreign-key-index-inventory-incomplete` and suppress loss and uncertainty
  diagnostics.
- Partial indexes, expression indexes and unverified indexes (or indexes missing
  `keyColumns`) emit `foreign-key-index-coverage-uncertain` when coverage of a
  retained foreign key depends on them—that is, when no definite ordinary index
  covers the foreign key on the affected side and the uncertain index cannot be
  ruled out (expression indexes, indexes with empty/omitted `keyColumns`, or
  partial/unverified indexes whose leading key columns cover the foreign key).
- Partial or unverified indexes whose known leading key columns definitely do
  not cover the foreign key do not suppress a loss finding.
- Duplicate foreign key or index identities in the same snapshot, conflicting
  column lists on a retained foreign key, sparse arrays, invalid identifiers or
  sources, and inputs exceeding bounds throw errors instead of emitting
  partial results.

## Bounds and provenance

Each snapshot is bounded to 10,000 foreign keys and 10,000 indexes, column lists
and expression lists to 64 entries, identifiers to 256 characters, source
references to 100 unique normalized paths of at most 512 characters with
positive integer line numbers, and output to 10,000 diagnostics. All outputs are
deterministically sorted and inputs are never mutated.

Each result reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This helper is internal to `@ctr/evidence`;
package exports, live sandbox execution, DataGuard manifest wiring and policy
remain unchanged. No live database test or performance benchmark was run.
