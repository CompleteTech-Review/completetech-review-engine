# Migration unique index prefix redundancy

`compareMigrationUniquePrefixRedundancy` compares caller-normalized before and
after index inventories offline. It reports a newly added index only when its
table is retained, an existing unique index is retained with the same definition,
and the complete unique key matches the candidate's leading ordered keys. It
does not parse or execute SQL, inspect query plans, estimate query cost, or
recommend automatic index removal.

Both inventories explicitly identify retained tables and carry up to 10,000
indexes. Each index supplies its qualified identity, uniqueness, known method,
unconditional or partial predicate state, and ordered keys. Every key supplies
its column, collation (including explicit `null` for the known default), operator
class, direction, and null ordering. Missing or invalid comparison metadata is
inconclusive; no default semantics are guessed. Only `btree` participates because
the finding depends on ordered leading-key support. The candidate and retained
unique index must use that same method. Only unconditional candidates and
unconditional retained unique indexes participate. Included columns do not
participate in key matching.

`index-unique-prefix-redundancy` identifies both indexes by name and schema/table,
includes the full unique key columns and candidate trailing key columns, and
carries validated migration source coordinates. Diagnostics and sources are
sorted deterministically. Duplicate index identities are inconclusive. Incomplete
inventories suppress findings. Identical index names in separate schemas remain
independent. Results have `maxEvidenceLevel: static_tool` and validator version
`1.0.0`.

This evidence indicates structural prefix overlap only. A candidate's trailing
keys or included columns may provide covering benefits; no measured workload or
query-plan evidence is available here, so reviewers must assess those tradeoffs.
