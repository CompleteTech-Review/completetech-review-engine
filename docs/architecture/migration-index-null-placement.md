# Migration index null placement comparison

`compareMigrationIndexNullPlacement` is an offline comparison over caller-normalized
before and after B-tree index inventories. The caller supplies index identities
(`schema`, `table`, `name`), index `method` (`'btree'`), ordered key entries
(`column`, `direction`, caller-resolved `effectiveNullPlacement`, and optional
`nullPlacementForm`), optional `includedColumns`, optional `expressions` markers,
inventory completeness flags and migration source coordinates. The helper does not
connect to a database, parse or execute SQL, guess engine defaults, inspect query
plans or predict performance.

## Supported subset

For retained B-tree indexes matched strictly by `(schema, table, name)` when both
inventories are marked `complete: true`:

- Key columns and sort directions (`'asc'` or `'desc'`) must match at every
  ordinal before null placement is compared.
- Only caller-resolved effective placements (`'nulls_first'` or `'nulls_last'`)
  are accepted. Optional `nullPlacementForm` values (`'explicit'` or `'default'`)
  compare equal whenever `effectiveNullPlacement` matches.
- Each affected key position emits an entry in `changes` with its 1-based
  `ordinal`, `column`, `direction`, `beforeNullPlacement` and
  `afterNullPlacement`, alongside sorted migration `sources`.
- Identical index names in different schemas are compared independently.
- Changes limited to `includedColumns` and added or removed indexes are ignored.

## Inconclusive inputs and limitations

- Incomplete inventories (`complete: false` on either side) emit
  `index-null-placement-inventory-incomplete` and suppress placement findings.
- Indexes with non-empty `expressions` emit `index-null-placement-inconclusive`
  with `reason: 'expression-key'`.
- Indexes missing or carrying invalid `schema`, `table`, `name`, `method`,
  `keys`, `column`, `direction`, `nullPlacementForm`, `includedColumns` or
  `expressions` emit `index-null-placement-inconclusive` with
  `reason: 'missing-metadata'`.
- Indexes whose `method` is not `'btree'` emit
  `index-null-placement-inconclusive` with `reason: 'unsupported-method'`.
- Key entries with omitted or unrecognized `effectiveNullPlacement` (for example,
  unresolved engine defaults) emit `index-null-placement-inconclusive` with
  `reason: 'unknown-null-placement'`.
- Duplicate `(schema, table, name)` entries on the same side emit
  `index-null-placement-inconclusive` with `reason: 'ambiguous-identity'`.
- Retained indexes whose ordered key columns differ emit
  `index-null-placement-inconclusive` with `reason: 'key-mismatch'`.
- Retained indexes with matching key columns whose sort directions differ emit
  `index-null-placement-inconclusive` with `reason: 'direction-mismatch'`,
  keeping null-placement comparisons distinct from sort-direction changes.
- Rename hints are not supported; indexes must match by `(schema, table, name)`.

## Bounds, ordering and evidence ceiling

- Traversal is bounded to `10000` indexes per inventory, `64` key entries or
  expressions per index, `256` included columns per index and `100` source
  coordinates. Structurally malformed or over-limit inputs throw an error.
- Diagnostics are sorted deterministically regardless of input order and bounded
  to `1000` entries; overflow appends `index-null-placement-output-truncated`
  with the omitted count and limit.
- Each result records `maxEvidenceLevel: static_tool` and validator version
  `1.0.0`. This module is internal to `@ctr/evidence`; it does not modify shared
  exports, runtime wiring or evidence ceilings.
