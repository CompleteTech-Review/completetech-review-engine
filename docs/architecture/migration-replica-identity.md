# Migration replica identity

`compareMigrationReplicaIdentity` compares caller-normalized, complete before and
after PostgreSQL replica identity inventories and remains internal to
`@ctr/evidence`; package exports are unchanged. Table identities use exact,
case-sensitive `(schema, table)` tuples, so same-named tables in separate schemas
are independent.

Each observation has an explicit `default`, `index`, `full` or `nothing` mode.
`index` requires resolved identity columns. `default` may include resolved primary
key columns or omit them when the catalog did not resolve a usable primary key.
`full` and `nothing` do not accept columns. A resolved default key and explicit
index with the same ordered columns are treated as equivalent effective
identities. Column order is significant. The helper reports a move to `nothing`,
loss of a previously resolved usable key, changed resolved identity columns, and
a mode change between column-less identities. In particular, `FULL` is distinct
from an unresolved `DEFAULT`; unchanged `FULL` produces no diagnostic.

The helper does not infer whether a publication includes a table or establish
replication policy. It performs no SQL parsing, database access or I/O. Callers
are responsible for catalog normalization, completeness and migration source
relevance. Added or removed table observations are not compared because the
helper reports retained-table identity changes only.

Inputs are not mutated. Diagnostics sort by `(schema, table)` and sources by
`(path, line)`, regardless of input order. Duplicate table identities,
incomplete inventories, malformed catalog data and oversized inputs throw rather
than guess. Limits are 10,000 observations per inventory, 64 identity columns
per observation, 10,000 diagnostics, and 1–100 unique source locations. Schema,
table and column identifiers are non-blank strings of at most 256 characters
without ASCII control characters. Source paths are at most 512 characters and
must use `[A-Za-z0-9_./-]+` without empty, `.` or `..` path segments; line
numbers are positive safe integers.

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This is evidence from normalized catalog
observations and does not claim that an external tool, CI check, migration or
database test ran.
