# Migration foreign key targets

`compareMigrationForeignKeyTargets` detects when an existing foreign key constraint is redirected to a different schema-qualified referenced relation or a different ordered local-to-remote column mapping. It reuses `ForeignKeyDefinition` and `MigrationForeignKeySource` from `migration-foreign-key-delta.ts` and remains internal to `@ctr/evidence`.

## Supported subset

When both inventories are complete, constraints are matched by stable source constraint identity `(source.schema, source.table, name)` together with caller-supplied trusted `renames`. For each matched constraint:

- Referenced relation changes compare `target.schema` and `target.table` with schema qualification preserved.
- Column mapping changes compare ordered `(sourceColumn, targetColumn)` pairs independent of declaration order. Consistently reordering both sides produces no diagnostic; swapping only one side reports `mappingChanged: true`.
- Confirmed redirections emit `redirected-foreign-key` diagnostics with both `before` and `after` definitions, optional `renamedTo`, `targetChanged` and `mappingChanged` flags, validated sorted migration `sources`, and `static_tool` attribution.
- Diagnostics are ordered deterministically by source constraint identity.

## Limitations and exclusions

- **Incomplete inventories:** If either `before.complete` or `after.complete` is `false`, the comparator still validates input shapes and bounds, then returns `conclusive: false`, `uncertainty: 'incomplete-inventory'`, and no diagnostics. Missing rename endpoints are not rejected while either inventory is incomplete.
- **Input bounds and ambiguity:** Inventories, column lists, and rename lists are capped at `10000` entries; identifiers at `256` characters without control characters; migration source references at `100` entries and `512`-character normalized relative paths. Sparse arrays, duplicate source constraint identities, self-renames, duplicate rename sources or targets, missing rename endpoints on complete inventories, and collisions between an unrenamed existing constraint and a rename target are rejected.
- **Excluded semantics:** Foreign key `ON DELETE` / `ON UPDATE` actions, constraint validation status (`NOT VALID` / `VALIDATED`), deferrability, and removed or newly added constraints are excluded. Extra properties on caller objects are ignored.
- **Offline evidence only:** This module does not parse SQL, connect to a database, infer renames, or execute migrations. Trustworthy decoded inventories, source locations, and rename mappings must be supplied by the caller.
