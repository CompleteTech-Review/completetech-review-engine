# Migration composite foreign key nullability

`compareMigrationCompositeNullability` compares caller-decoded foreign key definitions before and after a migration to identify effective nullability changes under `MATCH FULL`. It follows the offline helper conventions of `migration-foreign-key-delta.ts` in `@ctr/evidence` and is not wired into package exports, execution, UI, or policy.

When both inventories are complete, retained constraints are matched by schema-qualified table (`schema`, `table`) and constraint name (`constraint`). Duplicate constraint names in separate schemas remain distinct. For a retained composite (`columns.length >= 2`) `MATCH FULL` foreign key with unchanged match semantics and unchanged ordered column membership, the helper reports `composite-match-full-nullability-tightened` when every referencing column was previously `nullable` and at least one—but not all—referencing columns become `nonnullable`. The diagnostic preserves the qualified table, constraint name, ordered referencing columns, `tightenedColumns`, `affectedNullableColumns` (the remaining nullable members that can no longer participate in a fully null tuple), and validated, sorted migration `sources`.

All-column tightening, already mixed keys, `MATCH SIMPLE` keys, single-column keys, and constraints with changed membership, column order, or match semantics produce no diagnostic. Incomplete before or after inventories return `conclusive: false` with no diagnostics. Unknown nullability on a retained composite `MATCH FULL` key with unchanged membership and match semantics marks the result `conclusive: false` and emits no finding for that key.

Inputs are strictly validated and bounded (`10000` foreign keys and columns per inventory, `100` migration source references, `256`-character identifier parts, `512`-character normalized relative paths, no control characters, no sparse arrays, and no duplicate constraint identities, column names, or source locations). Output carries `static_tool` provenance only after input validation succeeds.

## Assumptions and limits

- This helper is offline evidence only: it does not parse SQL, execute DDL, infer row contents, inspect a live database, or verify that migration sources accurately describe the schema change.
- Callers must supply complete, decoded inventories, accurate column nullability, and verified migration source locations.
- Changed constraint membership, column ordering, or match semantics are treated as outside this comparison.
