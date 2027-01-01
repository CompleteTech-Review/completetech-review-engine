# Migration view output name collisions

`compareMigrationViewOutputCollisions` compares caller-resolved output projections
before and after a migration. It reports each newly involved output position
whose final exposed name duplicates another output in the same schema-qualified
view. Diagnostics include the exact output name, current position, resolved
source relation and column, and all colliding positions. A name already
duplicated by the same source projections is not reported again; adding another
source to that group reports the newly involved position. Reordering input
records alone has no effect because comparison is deterministic and uses source
references to recognize existing group members.

Names and identifiers are compared exactly and case-sensitively. The caller
must provide normalized, explicitly resolved schema, view, output name, stable
position, and source identifiers. The helper does not parse SQL, expand
wildcards, infer identifier folding, or resolve aliases. Views are compared
only within the same schema and view identity. Separate complete inventories
allow disjoint view schemas without cross-comparison.

Each side accepts at most 10,000 projections. Identifiers and names are
nonblank strings of at most 256 characters without ASCII control characters;
positions are nonnegative safe integers unique within each qualified view. An
incomplete inventory returns an `incomplete-inventory` uncertainty and omits
the result-level evidence ceiling. Known duplicate groups are still returned,
but absence of additional collisions cannot be concluded for that side (for
example, when wildcard expansion is incomplete). Complete results and
diagnostics carry `static_tool`, the ceiling for this offline comparison, not
proof that a database engine or migration was exercised.

The helper is internal to `@ctr/evidence`; it is not exported from the package
entry point or connected to runtime execution. Callers remain responsible for
source resolution, normalization, and completeness claims.
