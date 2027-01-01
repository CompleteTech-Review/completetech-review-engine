# Migration partition boundary ownership

`compareMigrationPartitionBoundaryOwnership` compares complete, caller-normalized
integer range layouts for matching parent tables. It reports maximal half-open
intervals whose owner changes while the union of covered values stays identical.
Each partition has an explicit stable `id`; its optional display `name` is ignored
for ownership, so a rename that preserves the stable identity is not reported.
Splits and merges can use new stable identities and are reported where ownership
changes. Parent identity is the exact, case-sensitive schema and table pair, and
the partition key must also remain identical.

Endpoints are safe JavaScript integers and are converted to `bigint` before
comparison. Ranges use `[lowerInclusive, upperExclusive)` semantics; touching
ranges are adjacent without sharing a value. Duplicate parent identities,
duplicate partition IDs within a parent, invalid ranges and malformed source
references are rejected. Incomplete inventories, changed parent coverage,
changed partition keys, or overlaps yield inconclusive results and no ownership
diagnostics for that parent. Inventory and per-parent partition counts are capped
at 10,000; migration sources are capped at 100.

Results include the parent, old and new stable owner IDs, and normalized
migration source references. Provenance is capped at `static_tool`: the helper
does not parse or execute SQL, read a database catalog or stored rows, establish
that any row moved, or prove that a migration ran. Callers must supply complete,
correctly normalized layouts and stable identity mappings. Default partitions
and unbounded ranges are outside this helper's bounded integer model.
