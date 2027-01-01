# Migration foreign key deferral fit

`compareMigrationForeignKeyDeferralFit` compares caller-normalized table and foreign key inventories before and after a migration. It reports newly cyclic strongly connected components in the graph of retained tables when separate inserts have no preexisting parent rows. Edges point from a referencing table to the referenced parent and are included only when every referencing column is explicitly nonnullable, the ordered column mapping is verified, and the constraint is known to be `NOT DEFERRABLE`. Deferrable constraints are excluded because a transaction can defer their checks, even when they are initially immediate.

The analyzer compares the before and after SCC partitions, so a cycle already present in the before inventory is not reported as new. Each finding includes a deterministic closed cycle witness; parallel constraints stay distinct and the lexically first usable constraint is selected. Nullable foreign keys provide an escape from the insert dependency graph. An incomplete inventory or any ambiguous mapping, unknown nullability, or unknown deferral state makes the comparison inconclusive and suppresses findings.

Inputs are bounded to 10,000 tables and constraints per snapshot, 64 columns per foreign key, 100 source references, 256-character identifiers, and normalized relative source paths. Duplicate tables, constraint identities, columns, and source locations are rejected. Results carry `static_tool` provenance. This helper is not wired into exports, execution, UI, or policy.

## Assumptions and limits

- Callers decode inventories and establish completeness, nullability, deferral state, and ordered column correspondence. The helper does not parse SQL, execute migrations, inspect a database, or verify those claims.
- The result models separate inserts with no preexisting parent rows. Existing rows, transaction ordering, application behavior, and other ways to satisfy a foreign key can change the practical outcome.
- A cycle finding means the supplied after-state graph contains an unavoidable immediate insert dependency cycle under that model. It does not claim a migration failed or that a live system is broken.
