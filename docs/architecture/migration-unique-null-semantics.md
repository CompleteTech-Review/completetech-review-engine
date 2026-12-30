# Migration unique null semantics

`compareMigrationUniqueNullSemantics` compares caller-normalized unique constraint
inventories on retained, schema-qualified tables. A constraint is paired by schema,
table, and constraint name; its sorted key column membership must also be identical.
Renamed constraints or changed key membership are outside this comparison.

The caller resolves each constraint's effective null treatment to `distinct`,
`not-distinct`, or `unknown`, including database defaults. The analyzer reports either
transition direction only when both treatments are resolved and nullable metadata is
known for every key column on both sides. At least one key column must be nullable on
either side. The finding includes the normalized key, affected nullable columns, and
the migration source locations supplied for both inventories. Fully non-null keys,
missing or unknown nullability, and unresolved treatments are inconclusive.

Both inventories must be complete to report transitions. Inventories are bounded to
10,000 tables and constraints, 100,000 nullable-column entries, and 1,000 columns per
key. Source lists are bounded to 100 locations per side. Duplicate table, column, or
constraint identities and malformed values are rejected.

This helper performs no SQL parsing, data inspection, or migration execution. It does
not establish whether existing rows contain nulls or duplicate values. Provenance
sets the maximum evidence level to `static_tool`; it does not prove a tool ran or
establish trusted source attribution. The helper is not integrated with sandbox
activation, manifests, or UI.
