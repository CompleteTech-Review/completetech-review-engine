# Migration index lookup-key coverage

`compareMigrationIndexKeyCoverage` is an internal offline comparison over
caller-normalized before and after index inventories and caller-declared lookup
keys. Each lookup identifies a schema, table and ordered key-column prefix. The
caller supplies complete inventory flags, B-tree method, key columns, included
columns, ordinary/unique/primary and partial-index status, validity/readiness,
expression markers and migration source coordinates.

An index covers a lookup when it is a usable, ordinary, non-partial B-tree index
on the same schema and table and its ordered key columns begin with every
declared lookup key column. Additional trailing key columns are allowed.
Included columns are not key columns. Index names do not determine coverage, so
an equivalent replacement under another name preserves coverage. When at least
one usable index covered a lookup before and none covers it after, the helper
emits `lookup-index-prefix-lost` and lists the former index names. Schemas and
tables are compared independently.

The caller must provide normalized column identities and accurate PostgreSQL
index metadata. Missing or malformed candidates, non-B-tree indexes, unique or
primary indexes, unavailable indexes (`valid` or `ready` is false or missing),
partial indexes and expression indexes do not count as coverage. The helper
does not infer predicates or expression equivalence. Incomplete inventories emit
`lookup-index-inventory-incomplete` and suppress loss findings because absence
cannot be established.

The helper does not connect to a database, parse or execute SQL, inspect planner
choices, predict performance or guarantee that a query will use an index. Results
retain validated, sorted migration source coordinates and report
`maxEvidenceLevel: static_tool`. The implementation remains internal to
`@ctr/evidence` and does not change package exports or runtime behavior.
