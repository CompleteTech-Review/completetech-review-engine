# Migration unique constraint comparison

`compareMigrationUniqueConstraints` compares caller-normalized inventories of
declared unique constraints and qualified tables. It reports a newly imposed
uniqueness membership only when that table exists in both inventories. Constraint
names and column order do not affect membership; schema and table names do. Source
coordinates are carried on each diagnostic separately from constraint identity.

Both inventories must be marked complete before additions are confirmed. An
incomplete inventory produces an `unique-constraint-inventory-incomplete`
`static_tool` diagnostic and no confirmed additions. Partial indexes, expression
keys, unresolved identities and repeated columns produce stable unsupported
diagnostics. An unresolved identity suppresses confirmed additions because it could
refer to any table; a partial or expression constraint suppresses additions for its
identified table. New tables are not treated as retained tables.

The caller supplies normalized table and constraint inventories, the completeness
claim and migration source references. The helper performs no SQL execution, I/O or
row inspection, and makes no prediction about existing data conflicts or whether a
migration will succeed. Provenance sets the maximum evidence level to `static_tool`;
it does not prove a tool ran or establish trusted source attribution. This internal
offline helper is not integrated with sandbox activation, manifests or UI.
