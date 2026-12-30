# Migration foreign key delta

`compareMigrationForeignKeys` compares caller-decoded inventories before and after a migration. The caller supplies migration source locations and a completeness flag for each inventory; this module does not parse SQL or inspect a database.

When both inventories are complete, the comparator reports a `removed-foreign-key` only when no after relationship has the same schema-qualified source table, schema-qualified target table, and ordered source/target column pairs. Constraint names are descriptive input and do not participate in matching. Reordering all pairs consistently preserves the relationship; swapping only one side changes the pairing. Added relationships produce no removal diagnostic.

An incomplete before or after inventory returns `conclusive: false` and no diagnostics. Inputs with empty or mismatched source and target column arrays, duplicate source or target columns, duplicate relationships, invalid migration references, or more than the configured inventory bounds are rejected. Confirmed removals preserve validated, sorted migration source locations and carry `static_tool` attribution.

This is offline evidence only. It does not establish that SQL was parsed correctly, execute a schema migration, verify a live database, or apply automatic remediation. Those checks remain open to an integration that can provide trustworthy decoded inventories and source locations.
