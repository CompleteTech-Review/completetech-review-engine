# Migration index operator class comparison

`compareMigrationIndexOperatorClasses` compares caller-normalized inventories
without connecting to PostgreSQL, parsing or executing SQL, or predicting query
planner behavior. Each inventory contains bounded index records identified by
schema, table and index name, the index method, and an ordered list of ordinary
key columns with resolved operator class identities. Included columns are not
operator-class keys.

Retained indexes are compared only when their identity and method are unchanged.
Within those indexes, keys are matched by column identity, so a reordered key
cannot transfer its operator class to the column that moved into its position.
Expression keys are inconclusive. Operator class identity is the exact
`(schema, name)` pair. The caller marks an identity as `explicit` or `default`
to distinguish a resolved default from absent metadata; the resolution label
does not make two otherwise identical identities different. Changed identities
produce `index-key-operator-class-changed`, with both exact identities, the key
column, index method and migration sources.

This complements `compareMigrationIndexColumnOrder`: that helper identifies
changes to the ordered leading key prefix, while this helper identifies a class
change on a retained ordinary key with a stable column identity and index
method. Neither helper infers planner behavior or measured performance.

Incomplete inventories produce
`index-operator-class-inventory-incomplete` and suppress change findings.
Missing identities, methods, key columns or resolved operator class metadata
produce `index-operator-class-inconclusive`; expression keys have their own
inconclusive reason. Duplicate index identities are ambiguous and suppress that
index. Inputs are capped at 10,000 indexes per inventory and 100 validated
migration sources. Results carry `maxEvidenceLevel: static_tool`.
