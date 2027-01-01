# Migration ON DELETE SET NULL column subset

`compareMigrationDeleteNullColumnSubset` compares caller-normalized, complete before and
after composite foreign key inventories to detect retained PostgreSQL constraints whose
`ON DELETE SET NULL` action stays unchanged while the explicit subset of referencing
columns it clears changes.

## Supported subset

Entries reuse the `ForeignKeyIdentity`, `ForeignKeyDefinition`, `ReferentialAction`, and
`MigrationSource` types from `migration-foreign-key-actions.ts`, adding an optional
`onDeleteSetNullColumns` array on `ForeignKeyDeleteNullDefinition`.

- An omitted `onDeleteSetNullColumns` property (`undefined`) is interpreted as clearing
  all referencing columns (`columns`), matching PostgreSQL's `ON DELETE SET NULL`
  default behavior.
- An explicit `onDeleteSetNullColumns` list is accepted only when `onDelete` is
  `'SET NULL'`, must be non-empty, must contain no duplicates, and must only reference
  columns present in the constraint's `columns` list.
- Effective column sets are compared as sets, so reordering the same explicit list or
  matching an omitted list with an explicit full list emits no diagnostic.
- Diagnostics (`changed-on-delete-set-null-columns`) report `beforeColumns`,
  `afterColumns`, `newlyClearedColumns`, and `preservedColumns` in constraint column
  order, alongside `beforeExplicit`, `afterExplicit`, the normalized `foreignKey`
  identity, and sorted `sources`.
- Dropped and added constraints, and constraints whose `ON DELETE` action changed or is
  not `'SET NULL'`, are excluded and emit no diagnostics. Changes to `ON UPDATE` do not
  suppress an `ON DELETE SET NULL` subset diagnostic.

## Rejection rules and bounds

Incomplete inventories (`complete: false`), duplicate `(schema, table, constraint)`
names within a snapshot, retargeted or reordered constraints sharing the same
`(schema, table, constraint)` name across snapshots, unknown referential actions, empty
or malformed `onDeleteSetNullColumns`, duplicate or nonmember subset columns, sparse
arrays, invalid identifiers, and malformed or duplicate source references throw instead
of producing definite diagnostics.

Each inventory is bounded to 10,000 foreign keys, each composite key and subset list to
64 columns, identifiers to 256 characters, source references to 100 unique paths of at
most 512 characters with positive line numbers, and output to 10,000 diagnostics.
Diagnostics are sorted deterministically by the full foreign key identity, and source
references are sorted by path and line. The helper does not mutate inputs and performs
no I/O.

## Explicit uncertainty and scope

This helper models only PostgreSQL's `ON DELETE SET NULL (column, ...)` syntax. It does
not extend this syntax to `ON UPDATE`, does not parse SQL, does not connect to a
database, and does not predict which rows will be affected or whether a migration is
safe. Callers must establish source binding, inventory completeness, explicit actions,
and database-accurate identifier normalization.

Validator provenance is separate from the diagnostic list and sets a maximum evidence
level of `static_tool`; it does not prove that a tool ran or authorize an evidence
assignment. The helper remains internal and offline and is not exported or integrated
into the runtime or DataGuard manifest.
