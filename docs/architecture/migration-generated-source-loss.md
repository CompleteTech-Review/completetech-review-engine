# Migration generated column source loss

`analyzeMigrationGeneratedSourceLoss` extends DataGuard's generated column checks beyond
generation mode changes (`migration-generated-columns.ts`). It compares explicit,
caller-normalized source column dependencies for retained generated columns across
complete `before` and `after` column inventories, and reports references whose source
column disappears from the final declared schema.

## Types and reuse

The helper reuses `ColumnIdentity` and `MigrationSource` from
`migration-column-delta.ts` and `TableIdentity` and `TableRename` from
`migration-table-loss.ts`. All identities use exact, case-sensitive schema, table and
column names, keeping same-named columns in different schemas distinct.

## Behavior

- A generated column is considered **retained** when it appears as a
  `generatedColumn` in `beforeDependencies` and its resolved identity (after applying
  explicit `tableRenames` and `columnRenames`) still exists in `after`.
- For each explicit dependency edge in `afterDependencies` belonging to a retained
  generated column, if `sourceColumn` is absent from `after`, the analyzer emits
  `missing-generated-source-column` with the original `before` generated column
  identity, optional `renamedTo` (when table or column renames changed its identity),
  the missing `sourceColumn`, and sorted migration `sources`.
- Synchronized table and column renames resolve cleanly when the renamed source
  column exists in `after`.
- Replacement expressions that switch a retained generated column to another existing
  column in `after` do not trigger a diagnostic even if the old source column is
  removed.
- Non-retained and newly added generated columns are ignored.

## Input assumptions and limits

- All four inventories (`before`, `after`, `beforeDependencies`, `afterDependencies`)
  must declare `complete: true`.
- Malformed, duplicate, conflicting or oversized inputs throw instead of emitting
  partial findings.
- Each inventory and rename list is bounded to 10,000 entries. Identifier parts are
  non-empty, trimmed, free of control characters and at most 256 characters. Source
  coordinates require 1 to 100 unique entries with validated relative paths (at most
  512 characters) and positive safe-integer line numbers.
- Every `beforeDependencies` entry must reference columns present in `before`.
  `afterDependencies` may reference a missing `sourceColumn`, because that absence is
  what produces `missing-generated-source-column`.
- `tableRenames` may cross schemas, must reference tables derived from `before` and
  `after` columns, and must form an unambiguous one-to-one mapping with no collision
  against unrenamed surviving tables.
- `columnRenames` must map an existing `before` column to an existing `after` column
  in the table resolved by `tableRenames`, with no duplicate endpoints and no
  collision against unrenamed surviving columns.
- If a retained generated column has zero entries in `afterDependencies`, no diagnostic
  is emitted (consistent with `complete: true` declaring no remaining column
  dependencies).
- Input objects are not mutated. Expression bodies are excluded from types and never
  copied into diagnostics.
- SQL parsing, expression inspection, migration execution and inferring migration
  success are out of scope.

## Provenance and integration

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This ceiling does not imply that an external tool
or CI job ran. The module is internal to `@ctr/evidence` and is not re-exported from
shared package entrypoints or wired into runtime or DataGuard execution. No live
migration, SQL, CI or database test was performed.
