# Migration sequence shared defaults

`compareMigrationSequenceSharedDefaults` detects migrations that leave a
retained column default bound to a sequence whose owning column is removed. It
reuses `ColumnIdentity` and `MigrationSource` from `migration-column-delta.ts`
and `MigrationSequenceInventory`, `SequenceDefinition`, `SequenceIdentity`, and
`SequenceOwnership` from `migration-sequence-ownership.ts`.

All comparisons use exact, case-sensitive schema-qualified identities
(`schema.sequence` and `schema.table.column`). Same-named sequences, tables, or
columns in different schemas remain distinct.

## Inputs and lifecycle model

Callers supply explicit, normalized lifecycle facts rather than free-form SQL:

- `before`: complete sequence ownership inventory (`owned`, `unowned`, or
  `unknown`).
- `columnCorrespondence` (optional): one-to-one mapping from before-migration
  columns to after-migration columns for renames or table moves.
- `beforeDefaults` and `afterDefaults`: complete inventories mapping columns
  to `{ state: 'sequence', sequence }`, `{ state: 'none' }`, or
  `{ state: 'unknown' }`, with optional per-default source locations.
- `removals`: planned column removals with source locations and optional
  non-negative safe-integer `order`.
- `ownershipChanges` (optional): planned `transfer` (to an explicit
  `newOwner`) or `detach` operations for a sequence, each with source locations
  and optional `order`.
- `sources`: between 1 and 100 unique top-level migration source locations.

## Evaluation and diagnostics

For each sequence owned before the migration whose owning column is in
`removals`, the comparator collects surviving consumers: columns bound to that
sequence before the migration that are not removed, mapped through
`columnCorrespondence`, and whose after-migration default either remains bound
to the same sequence (`dependencyState: 'sequence'`) or becomes `unknown`
(`dependencyState: 'unknown'`). Consumers that are removed or whose defaults are
dropped or replaced are excluded.

Results are grouped per affected sequence with deduplicated, sorted `sources`
and deterministically sorted `consumers`:

- `sequence-lost-with-owner`: at least one known surviving consumer remains and
  no safe transfer or detachment precedes the owner removal (no ownership change,
  ownership change ordered after removal, or transfer targeting a column that is
  also removed).
- `sequence-ownership-order-ambiguous`: ownership change(s) exist for the
  sequence, but ordering relative to the owner removal cannot be established
  (missing `order`, equal `order`, or multiple ownership changes for the same
  sequence).
- `sequence-consumer-inconclusive`: only `unknown` surviving consumer default
  dependencies remain on an otherwise affected sequence.

A single `detach` or `transfer` (to a non-removed column) with explicit `order`
strictly less than the owner removal's `order` suppresses the diagnostic.

## Unsupported cases

This module intentionally does not attempt to:

- Parse free-form SQL or predict database engine execution semantics.
- Expand implicit `DROP TABLE` or `CASCADE` effects into column removals;
  callers must list affected column removals explicitly.
- Resolve sequences whose pre-migration ownership is `unknown`.
- Infer `columnCorrespondence` or operation order from SQL text or file names.
- Detect runtime default expressions that reference sequences indirectly
  through views, triggers, functions, or dynamic SQL.
- Execute migrations, connect to databases, or integrate into runtime or
  DataGuard pipelines.

## Scope, bounds, and provenance

Following `migration-sequence-ownership.ts`, each inventory, correspondence
list, removal list, and ownership-change list is limited to 10,000 entries.
Identifiers are limited to 256 characters without control characters. Source
lists allow at most 100 unique relative paths of up to 512 characters with
positive safe-integer line numbers. Malformed, duplicate, incomplete, or
oversized inputs throw rather than emit partial results, and inputs are not
mutated.

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This does not imply that an external tool,
sandbox, CI pipeline, or database test executed.
