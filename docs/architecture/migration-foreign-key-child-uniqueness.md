# Migration foreign key child uniqueness

`compareMigrationForeignKeyChildUniqueness` compares normalized, complete child-side
foreign key and key inventories. For each retained foreign key it checks whether an
unconditional primary or unique key on the same child table has columns contained in
the foreign key's columns. Column order and constraint names do not affect this test.
A key over a strict subset still establishes uniqueness; a wider key does not.

Firm support requires complete key metadata, known key columns and no nullable key
columns. Partial keys, expression keys, incomplete key metadata and nullable key
columns produce an uncertainty result when they could support the foreign key. An
incomplete snapshot produces an inventory-incomplete result. Foreign keys are matched
by schema, table and constraint name, with their child column sets checked for
conflicts. Identical constraint names in different schemas remain independent.
Source paths and lines are validated, sorted and preserved in each diagnostic.

Inputs are bounded to 10,000 foreign keys and keys per snapshot, 64 columns per key
or foreign key, 100 source references, and 10,000 diagnostics. The helper performs no
I/O and returns `static_tool` as an evidence ceiling. Callers must authenticate the
inventories, establish completeness and normalization, and bind source references to
the migration. It does not parse SQL, inspect data or establish runtime cardinality.
The helper remains internal and is not wired into production policy or shared exports.
