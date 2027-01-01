# Migration enum default compatibility

`compareMigrationEnumDefaults` compares caller supplied before and after schema
inventories for retained enum backed columns. Columns are matched by exact,
case sensitive schema, table and column names. Enum types are matched by exact
schema and type names, so using another type with a different label set is
checked against that type's labels. A diagnostic is emitted when a previously
valid, explicitly resolved non-null literal default remains outside the after
enum's complete label set. A simultaneous repair to a valid default is clean.

An explicit `null` default is resolved and does not need to appear among enum
labels. Unknown expressions are not evaluated; they produce an unassessable
result. Incomplete overall inventories and incomplete or missing enum label
inventories are also reported as unassessable, separately from clean results.
Inputs are bounded to 10,000 enum types, columns and total labels; source
references are limited to 100. The comparison is deterministic, does no I/O,
and preserves sorted migration source references on findings. Its evidence
ceiling is `static_tool`.

The helper does not parse SQL, execute a migration, establish that a migration
ran, inspect stored rows, infer renamed columns, or evaluate defaults. Callers
must provide resolved literals, complete inventories, and relevant migration
sources. In particular, changes to default expressions that cannot be resolved
statically remain open for caller analysis.
