# Migration index INCLUDE coverage comparison

`compareMigrationIndexIncludes` compares caller-normalized before and after index
inventories offline. Callers provide table identities, index metadata, completeness
flags and migration source coordinates. The helper does not connect to a database,
parse SQL, execute migrations or inspect query plans.

Coverage identity uses the retained schema and table, normalized access method,
and ordered key columns. Index names and INCLUDE column order do not affect
identity. For each included column on a before index, the comparison reports a
loss only when no equivalent after index includes that column. Multiple equivalent
replacement indexes are combined for coverage, so one retaining replacement is
sufficient. A pure rename and a reordered INCLUDE list are silent; a key order or
method change creates a different identity. Tables absent from either inventory
are outside the comparison.

Inventories must be complete to produce loss diagnostics. Partial indexes,
expression keys and indexes without resolvable schema, table, name, method or key
columns produce `index-comparison-inconclusive` diagnostics. An unsupported index
blocks findings for its known table; unresolved identity blocks findings across
the inventory. The caller-normalized inventory is limited to 10,000 tables and
indexes, text identities to 256 characters, and source lists to 100 entries.
Results include source references and `maxEvidenceLevel: static_tool`, consistent
with DataGuard's evidence ceiling. They establish neither tool execution nor a
measured performance regression.
