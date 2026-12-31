# Migration index collation drift

`compareMigrationIndexCollationDrift` is an offline comparison over
caller-normalized before and after index inventories. It checks the
caller-resolved effective collation at each ordered text key position on a
retained index. A table column can keep its collation while an explicit index
`COLLATE` override changes, so column-level collation checks alone cannot detect
this drift.

## Why a collation change warrants review

Changing the effective collation of an index key alters how the index orders,
compares and deduplicates text values. Even when a migration leaves the table
column definition untouched, an index override change can affect:

- Query plan eligibility and sort-order assumptions for `ORDER BY`, range
  predicates and join conditions that rely on the index collation.
- Equality and uniqueness semantics where distinct collations disagree on case,
  accent or locale-specific ordering.
- Operational planning for rebuilds or verification against the target database
  engine.

This helper flags differences for human review only. It does **not** connect to
a database, inspect locale definitions, parse SQL or claim index corruption,
data loss or a measured performance regression.

## Matching and resolution

Following `compareMigrationIndexColumnOrder`:

- Indexes are matched by exact, case-sensitive `(schema, table, name)`, or by an
  unambiguous caller-supplied rename hint scoped to the same `(schema, table)`.
- Identical index names in different schemas are compared independently.
- Ordered key identity must be unchanged (`keys.length` and every `column` at
  each position must match). Reordered, shortened, extended or replaced key
  lists emit `index-collation-inconclusive` with `reason: 'key-order-changed'`
  instead of aligning collations across different columns.
- `includedColumns` are validated when supplied but excluded from both key
  alignment and collation comparison.
- Keys with `isText: false` remain part of positional alignment but are skipped
  during collation comparison. If the two sides disagree on `isText` for the
  same position, `index-collation-inconclusive` is emitted with
  `reason: 'ambiguous-alignment'`.

Collation values are compared strictly by exact string equality; the helper
never guesses equivalence from casing, hyphens or locale naming conventions.

- A known collation identifier is preserved with its `origin` (`'explicit'`,
  `'column'` or `'default'`).
- Unknown metadata (`collation` omitted or `null` when no inventory
  `defaultCollation` is provided, or `origin: 'unknown'`) is kept strictly
  distinct from a known default. Comparing unknown metadata against either a
  known default or another unknown emits `index-collation-inconclusive` with
  `reason: 'unknown-collation'` and preserves whichever side is known.
- Comparing a known default against a different explicit identifier emits
  `index-key-collation-changed` with `position`, `column`, `before`, `after`
  and sorted migration `sources`.

## Inconclusive inputs and limits

- Incomplete inventories (`complete: false` on either side) emit
  `index-collation-inventory-incomplete` and suppress drift findings.
- Indexes with non-empty `expressions` emit `index-collation-inconclusive` with
  `reason: 'expression-key'`.
- Missing or malformed index/key metadata (including invalid `origin`, `isText`,
  `collation` or `includedColumns` entries) emits
  `index-collation-inconclusive` with `reason: 'missing-metadata'`.
- Duplicate `(schema, table, name)` entries on the same side emit
  `index-collation-inconclusive` with `reason: 'ambiguous-identity'`.
- Rename hints that fan out, fan in or collide with an existing index name emit
  `index-collation-inconclusive` with `reason: 'ambiguous-rename'`.

Malformed `sources`, invalid inventory envelopes, oversized inventories (>10,000
indexes) and invalid `defaultCollation` values throw. Diagnostics and sources
are sorted deterministically, and inputs are never mutated.

Each result records `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'` as a ceiling only; it does not prove that a
tool ran or that CI executed. This module is internal to `@ctr/evidence` and
does not change package exports, sandbox execution or publication behavior.
