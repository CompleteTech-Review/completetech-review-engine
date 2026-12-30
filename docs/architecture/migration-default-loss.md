# Migration default loss

`analyzeMigrationDefaultLoss` compares caller-normalized, complete before and after
column inventories. It reuses `ColumnIdentity`, `ColumnDefinition` and
`MigrationSource` from `migration-column-delta.ts`. Identities use exact,
case-sensitive schema, table and column names; same-named columns in different
schemas remain distinct.

The caller supplies separate default and generation observations for both
inventories. Default state is `present`, `absent` or `unknown`. Generation state is
`ordinary`, `generated`, `identity` or `unknown`. Only surviving non-nullable
columns known to be ordinary on both sides are compared. A previously present
default followed by confirmed absence produces `default-lost`; an unknown after
default produces `default-loss-inconclusive`. An unknown prior default cannot
establish that a default was previously supplied and produces no loss finding.
Generated and identity columns, and columns with unknown generation status, are
outside this comparison.

Renames are never inferred. Explicit renames must remain within the same schema and
table, reference existing endpoints and form an unambiguous one-to-one mapping.
Removed columns do not produce default-loss diagnostics. Nullable columns and
columns whose default remains present are ignored.

Both inventories must be complete. Malformed, duplicate, conflicting or oversized
inputs throw rather than produce potentially misleading output. Each inventory,
observation list and rename list is limited to 10,000 entries; identifiers are
limited to 256 characters, and source references to 100 paths of at most 512
characters with positive line numbers. Diagnostics sort by full column identity;
source locations sort by path and line. The helper does not mutate inputs, execute
SQL, infer row contents or include raw default expressions.

Callers establish inventory completeness, normalized identifiers, source relevance,
and the accuracy of default and generation observations. Provenance reports
`validatorVersion: '1.0.0'` and `maxEvidenceLevel: 'static_tool'`; it does not prove
that an external tool ran. This standalone helper is not integrated into runtime or
DataGuard execution. No live migration, SQL, CI or database test was performed.
