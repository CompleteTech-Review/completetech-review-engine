# Migration ON UPDATE CASCADE paths

`findMigrationUpdateCascadePaths` analyzes caller-normalized `before` and `after`
foreign key inventories to find newly propagated key updates through chains of explicit
`ON UPDATE CASCADE` constraints. It models propagation strictly at the column level from
parent (referenced column) to child (local column) by matching ordered column pair
positions. Constraints with `NO ACTION`, `RESTRICT`, `SET NULL` or `SET DEFAULT` for
`ON UPDATE` do not propagate edges, including when `ON DELETE` is `CASCADE`.

Table-only connections are never followed: a downstream foreign key propagates an update
only when the updated child column participates at that exact position in the next
constraint's referenced key. Composite keys with crossed column positions are tracked
per pair index. For each `(source, target)` column pair that is newly reachable in
`after` (not already reachable in `before` by any path) and whose shortest witness in
`after` spans at least two constraints (beyond a direct edge), the helper returns one
stable shortest witness path, breaking equal-length ties lexicographically by step
`(from, to, constraint)`. Cycles terminate cleanly, and self-reachability back to the
origin column is excluded.

When either inventory has `complete: false`, reachability output is suppressed and the
result returns `conclusive: false` with empty diagnostics. Each inventory is limited to
10,000 foreign keys, composite keys to 64 columns with matching lengths and unique local
column names, identifiers to 256 characters, source references to 100 unique paths of at
most 512 characters and positive line numbers, traversal work to 250,000 edge
inspections, and output to 10,000 diagnostics. Exceeding a validation, traversal or
output bound throws rather than returning truncated or uncertain results. Inputs are not
mutated, and output ordering is independent of input order.

The caller must supply normalized identifiers, explicit referential actions, source
references and accurate completeness flags. This helper performs no SQL parsing, no
database access and no I/O, and does not claim that any rows changed. Validator
provenance records `maxEvidenceLevel: 'static_tool'` and does not establish that a tool
ran.

This standalone internal module is not exported from `@ctr/evidence` or wired into the
runtime or DataGuard manifest. Runtime and tool-pack integration, SQLFluff execution,
sandbox wiring and CI ingestion remain outside this change.
