# Migration ON DELETE CASCADE cycles

`findMigrationDeleteCascadeCycles` compares caller-normalized `before` and `after`
foreign key inventories to identify newly cyclic groups of tables under explicit
`ON DELETE CASCADE` propagation. It models a directed graph at the table level with
edges directed from parent (referenced table) to child (local table). Constraints with
`NO ACTION`, `RESTRICT`, `SET NULL` or `SET DEFAULT` for `ON DELETE` do not add edges,
and `ON UPDATE` actions are ignored entirely.

Strongly connected components (SCCs) are computed using an iterative Tarjan traversal.
An SCC is cyclic when it contains more than one table, or when a single table has an
explicit self-referencing `ON DELETE CASCADE` foreign key. Parallel `ON DELETE CASCADE`
constraints between the same pair of tables are preserved as distinct edges sorted
deterministically by `(from, to, constraint)`. A cyclic SCC in `after` is reported when
its sorted member set was not already cyclic in `before`; unchanged cycles with
reordered edges or additional parallel keys are not reported again. Disconnected schemas
and cross-schema relationships are handled using fully qualified `(schema, table)`
identities.

For each newly cyclic SCC, the helper emits one reproducible witness cycle containing
the actual foreign key constraint identities and sorted source references: for a
self-referencing table it selects the lexicographically smallest self-loop edge, and for
a multi-table SCC it runs a single bounded breadth-first search restricted to the SCC
starting from its lexicographically smallest table. This avoids enumerating all paths
and runs in time proportional to the component's nodes and edges. Output ordering is
independent of input ordering, and inputs are never mutated.

When either inventory has `complete: false`, cycle output is suppressed and the result
returns `conclusive: false` with empty diagnostics. Each inventory is limited to 10,000
foreign keys, composite keys to 64 columns with matching lengths and unique local column
names, identifiers to 256 characters, source references to 100 unique paths of at most
512 characters and positive line numbers, traversal work to 250,000 edge inspections,
and output to 10,000 diagnostics. Exceeding a validation, traversal or output bound
throws rather than returning truncated or uncertain results.

The caller must supply normalized identifiers, explicit referential actions, source
references and accurate completeness flags. This helper performs no SQL parsing, no
database access and no I/O. It reports static topology only and does not assert that a
database will reject a migration or that any rows are deleted. Validator provenance
records `maxEvidenceLevel: 'static_tool'` and does not establish that a tool ran.

This standalone internal module is not exported from `@ctr/evidence` or wired into the
runtime or DataGuard manifest. Runtime and tool-pack integration, SQLFluff execution,
sandbox wiring and CI ingestion remain outside this change.
