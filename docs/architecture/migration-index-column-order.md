# Migration index column order comparison

`compareMigrationIndexColumnOrder` is an offline comparison over caller-normalized
before and after index inventories. The caller supplies index identities (schema,
table and name), ordered key-column lists, optional included columns, optional
expression markers, optional rename hints, completeness flags and migration
source coordinates. The helper does not connect to a database, parse or execute
SQL, inspect query plans or claim a measured performance regression.

For surviving indexes matched by `(schema, table, name)`—or by an unambiguous
caller-supplied rename scoped to the same schema and table—the helper checks
whether the previous ordered `keyColumns` remain a leading prefix of the after
`keyColumns`:

- Appending trailing key columns (suffix extension) preserves the leading prefix
  and produces no finding.
- Changes limited to `includedColumns` leave the key prefix unchanged and produce
  no finding.
- Reordering, replacing or shortening the previously leading key columns emits
  `index-leading-prefix-lost` with `change` set to `reordered`, `replaced` or
  `shortened`, both ordered key lists (`beforeKeyColumns` and `afterKeyColumns`)
  and the normalized migration `sources`.

Identical index names in different schemas are compared independently. Removed
and newly added indexes are ignored here because ordinary index removals are
handled separately by `compareMigrationIndexRemovals`.

## Inconclusive inputs and limits

- Incomplete inventories (`complete: false` on either side) emit
  `index-order-inventory-incomplete` and suppress prefix-loss findings.
- Indexes with non-empty `expressions` emit `index-order-inconclusive` with
  `reason: 'expression-key'`.
- Indexes missing `schema`, `table`, `name` or non-empty valid `keyColumns`
  (or carrying invalid `includedColumns` / `expressions` entries) emit
  `index-order-inconclusive` with `reason: 'missing-metadata'`.
- Duplicate `(schema, table, name)` entries on the same side emit
  `index-order-inconclusive` with `reason: 'ambiguous-identity'`.
- Rename hints that fan out, fan in or collide with an existing index name emit
  `index-order-inconclusive` with `reason: 'ambiguous-rename'` and suppress
  comparison for the affected index identities.

Each result records `maxEvidenceLevel: static_tool` and validator version
`1.0.0`. This module is internal to `@ctr/evidence`; it does not modify package
exports, sandbox execution or publication behavior.
