# Migration index sort direction comparison

`compareMigrationIndexSortDirection` is an offline comparison over
caller-normalized before and after index inventories. It complements
`compareMigrationIndexColumnOrder` by comparing effective sort direction (`asc`
or `desc`) and null placement (`first` or `last`) on retained index key columns.

The helper does not connect to a database, parse or execute SQL, infer dialect
defaults, inspect query plans or claim a particular execution plan.

## Input contract

The caller supplies:

- `before` and `after` inventories with `complete: boolean` and up to 10,000
  index definitions each.
- For each index definition: `schema`, `table`, `name`, ordered `keyColumns`,
  optional `includedColumns` and optional index-level `expressions`.
- For each key column: `column`, effective `direction` (`asc` | `desc`),
  effective `nulls` (`first` | `last`) and optional `expression: boolean`.
- Optional `renames` scoped to the same `(schema, table)`.
- Non-empty, deduplicated migration `sources` (up to 100 entries) with safe
  relative paths and 1-based line numbers.

## Comparison rules

For retained indexes matched by `(schema, table, name)`—or by an unambiguous
caller-supplied rename scoped to the same schema and table:

- Only indexes whose before and after ordered `keyColumns` match in both length
  and column name at every position are compared. Reordered, replaced, shortened
  or extended key sequences are skipped because key-sequence changes are handled
  by `compareMigrationIndexColumnOrder`.
- `includedColumns` are validated when present and excluded from comparison.
- Identical index names in different schemas are compared independently.
- Removed and newly added indexes are ignored.
- For each position (1-based `position`) where both sides have resolved
  `direction` and `nulls`, any difference emits `index-sort-direction-changed`
  with `position`, `column`, `before: { direction, nulls }`,
  `after: { direction, nulls }` and normalized migration `sources`.

## Inconclusive inputs and limits

- Incomplete inventories (`complete: false` on either side) emit
  `index-sort-inventory-incomplete` and suppress direction-change findings.
- Unresolved or invalid `direction` or `nulls` attributes emit
  `index-sort-inconclusive` with `reason: 'unresolved-ordering'` without
  inferring dialect defaults. Other positions on the same index with resolved
  attributes are still compared.
- Non-empty index-level `expressions` or key columns with `expression: true`
  emit `index-sort-inconclusive` with `reason: 'expression-key'` and block
  comparison for that index.
- Missing or invalid `schema`, `table`, `name`, `keyColumns`, `includedColumns`
  or `expressions` metadata emit `index-sort-inconclusive` with
  `reason: 'missing-metadata'`.
- Duplicate `(schema, table, name)` entries on the same side emit
  `index-sort-inconclusive` with `reason: 'ambiguous-identity'` and suppress
  comparison for the affected identity.
- Rename hints that fan out, fan in or collide with an existing index name emit
  `index-sort-inconclusive` with `reason: 'ambiguous-rename'` and suppress
  comparison for the affected index identities.

Each result records `maxEvidenceLevel: static_tool` and validator version
`1.0.0`. This module is internal to `@ctr/evidence`; it does not modify package
exports, sandbox execution or publication behavior.
