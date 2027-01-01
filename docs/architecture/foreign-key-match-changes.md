# Foreign key MATCH mode changes

`compareForeignKeyMatchChanges` compares caller-normalized inventories before and after a migration. It matches constraints by schema, table, and constraint name, then requires the same referenced schema and table and the same ordered source and target columns. It reports only explicit `FULL` to `SIMPLE` or `SIMPLE` to `FULL` changes on retained composite keys. Single-column keys, unchanged modes, additions, removals, renamed constraints, and changed or reordered bindings do not produce a mode-change diagnostic. Referential actions are outside this comparison.

For a composite key, `MATCH FULL` allows a referencing tuple when all source columns are null or none are null; `MATCH SIMPLE` also permits a partially null tuple without requiring a referenced row. The diagnostic explains only this changed treatment of partially null tuples. An explicit unknown mode is reported as unknown, never interpreted as either mode. Incomplete inventories produce no inferred diagnostics. Duplicate schema/table/constraint identities and malformed or excessive inputs are rejected. Diagnostics and source coordinates are sorted deterministically, and output is bounded.

The focused test command is `pnpm --filter @ctr/evidence exec vitest run test/foreign-key-match-changes.test.ts --maxWorkers=1`.

This internal helper accepts metadata supplied by its caller. It does not parse or execute migrations, inspect a database, establish actual column nullability, determine whether any data contains partially null tuples or fails a constraint, or prove migration execution. `static_tool` is the maximum evidence level; the caller remains responsible for accurate normalized inventories, completeness, and source coordinates. No public export or live integration is added.
