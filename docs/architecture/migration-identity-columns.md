# Migration identity columns

`compareMigrationIdentityColumns` compares caller-normalized, complete before and
after column inventories for identity generation changes on retained columns. It
reuses `ColumnIdentity` and `MigrationSource` from `migration-column-delta.ts` and
remains internal to `@ctr/evidence`. Identities match on exact, case-sensitive
`(schema, table, column)` tuples so same-named columns in different schemas or
tables remain distinct.

Supported identity states are `none`, `by_default`, `always` and `unknown`. Only
retained columns present in both inventories are compared; added and dropped
columns are ignored. Unchanged states produce no diagnostic. Explicit transitions
are classified separately:

- `by_default` or `always` to `none`: `identity-generation-lost`
- `by_default` to `always`: `identity-changed-to-always` (affects explicit inserts)
- `always` to `by_default`: `identity-changed-to-by-default`
- `none` to `by_default` or `always`: `identity-generation-added`

If either side of a retained column reports `unknown`, the helper emits an
`inconclusive` entry with reason `unknown-identity-generation` instead of a
definitive diagnostic.

Both inventories must be complete. Incomplete inventories, duplicate column
identities, malformed metadata, sparse arrays, invalid source locations and
oversized inputs throw rather than produce a definitive diagnosis. Each inventory
is limited to 10,000 columns; identifiers are limited to 256 characters without
control characters; source references are limited to 100 unique path/line pairs
with relative paths of at most 512 characters and positive safe-integer lines.
Diagnostics, inconclusive entries and source references are sorted deterministically.
Inputs are not mutated and no migration text is retained.

Callers establish inventory completeness, normalized identifiers, identity states
and source relevance. Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`; it does not prove that an external tool ran.
The helper performs no I/O, does not infer defaults from SQL, and does not execute
migrations. It is not integrated into shared exports, runtime or DataGuard
execution. No live migration, SQL, CI or database test was performed.
