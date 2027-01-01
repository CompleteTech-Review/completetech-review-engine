# Migration deferred constraint comparison

`compareMigrationDeferredConstraints` compares caller-decoded inventories of
retained unique and foreign key constraints. Identity includes schema, table,
constraint name and kind. A comparison requires the ordered constrained columns
to match; foreign keys also require matching referenced schema, table and ordered
referenced columns. The comparator requires explicit normalized `deferrable` and
`initiallyDeferred` flags and rejects an initially deferred constraint that is not
deferrable.

A change in `initiallyDeferred` while deferrability is retained is reported as a
default timing change. A change in `deferrable` is reported as a capability change
and includes both complete states. Added, removed, renamed, kind-changed or
rebound constraints do not produce a transition. Both snapshots must be complete
for diagnostics; otherwise the result is inconclusive and contains no inferred
changes. Duplicate identities and malformed or excessive inputs are rejected.
Diagnostics and migration source coordinates are deterministic and the maximum
evidence level is `static_tool`.

This helper only compares static metadata supplied by its caller. It does not
parse SQL, execute migrations, inspect a live database, establish that a
migration ran, or infer failed transactions or runtime constraint behavior. It
does not prove that decoded inventories, completeness claims or source locations
are accurate. A trusted caller must provide those facts; no tool execution or CI
evidence is implied.
