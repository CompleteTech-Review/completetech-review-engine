# Migration foreign key match

`compareMigrationForeignKeyMatch` compares caller-decoded, declared `MATCH` semantics on
composite foreign keys before and after a migration. It reuses the `ForeignKeyDefinition`
and `MigrationForeignKeySource` shapes and the relationship identity from
`migration-foreign-key-delta`: exact, case-sensitive schema-qualified source table,
schema-qualified target table, and ordered `(sourceColumn, targetColumn)` pairs.
Constraint names are descriptive metadata and do not participate in matching, so
same-named constraints in different schemas remain distinct and renamed constraints
keep their identity.

## Supported input subset

Only composite foreign keys (`sourceColumns.length >= 2`) with explicit `SIMPLE` or
`FULL` match metadata are compared:

- `SIMPLE` to `FULL` emits `foreign-key-match-tightened-simple-to-full`, noting a
  declared tightening that can disallow partially null tuples.
- `FULL` to `SIMPLE` emits `foreign-key-match-loosened-full-to-simple`, noting a
  declared loosening of enforcement.
- Explicit `SIMPLE` (the SQL default when supplied by the caller) is distinguished from
  missing metadata (`undefined` or omitted). Missing metadata on either side of a
  matched composite key is never assumed to be `SIMPLE`; it emits no diagnostic and
  returns `conclusive: false`.
- Single-column keys, added or removed relationships, and changed targets or
  half-swapped column pairs emit no diagnostics. Consistently reordering
  `(sourceColumns, targetColumns)` preserves the relationship.
- Optional `sourceColumnNullable` booleans aligned with `sourceColumns` are summarized
  as `mixed`, `all-nullable`, `all-not-null`, or `unknown` without assuming nullability
  when omitted.

Unsupported match modes (such as `PARTIAL`, lowercase strings, empty strings, or
`null`), duplicate relationship identities within an inventory, sparse arrays, invalid
source references, mismatched column or nullability lengths, and inputs exceeding the
configured bounds (10,000 foreign keys per inventory, 64 columns per key, 256-character
identifiers, 100 unique source references of at most 512 characters, 10,000 diagnostics)
throw instead of producing findings.

An incomplete `before` or `after` inventory returns `conclusive: false` with no
diagnostics. Diagnostics are sorted deterministically by canonical relationship key,
source references are sorted by `(path, line)`, inputs are not mutated, and the helper
performs no I/O or database access.

## Evidence limits

This standalone helper is internal (not exported from `@ctr/evidence` or integrated into
the runtime or DataGuard manifest). It emits `static_tool` provenance metadata only; it
does not parse SQL, connect to a database, inspect existing rows, verify whether
partially null tuples exist in data, or establish that a tool ran in a sandbox.
SQLFluff, sandbox execution, trusted inventory provenance, and live database checks
remain open to runtime and tool-pack integration.
