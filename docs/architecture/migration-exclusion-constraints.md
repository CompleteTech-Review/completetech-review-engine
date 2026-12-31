# Migration exclusion constraint comparison

`compareMigrationExclusionConstraints` compares caller-normalized PostgreSQL exclusion constraint inventories offline. Each constraint must have an explicit schema, table and name, an ordered non-empty list of canonical expression identity and operator identity pairs, and a caller-supplied canonical identity for its effective predicate. Canonical identities are opaque labels: this helper neither receives SQL text nor parses or executes SQL.

For complete inventories, a constraint missing from the after inventory emits `exclusion-constraint-removed`. A retained constraint emits `exclusion-constraint-changed` when its ordered expression/operator pairs or effective predicate identity differs. Pair ordering is significant; for example, the operator identity `pg_catalog.&&` can represent PostgreSQL range overlap when the caller has normalized it that way. A changed predicate is reported as changed without asserting whether enforcement became weaker or stronger. Added constraints are outside this comparison.

## Evidence and ambiguity

- Every diagnostic includes caller-provided migration source locations. Locations are validated, sorted and bounded; output order is deterministic.
- Incomplete inventories emit `exclusion-constraint-inventory-incomplete` and suppress change and removal comparisons.
- Missing identities or canonical pair data emit `exclusion-constraint-inconclusive` with `missing-metadata`. An absent or empty effective predicate identity emits `unknown-predicate`.
- Duplicate `(schema, table, name)` identities are ambiguous and suppress comparison for that identity, including any apparent removal or change.
- Inventories are bounded to 10,000 constraints per side; source locations are bounded to 100.

Results carry `static_tool` attribution and validator version `1.0.0`. The module remains internal to `@ctr/evidence`; package exports are unchanged. It does not connect to PostgreSQL or claim that database tests ran.
