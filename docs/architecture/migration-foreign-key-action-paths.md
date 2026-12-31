# Migration foreign key delete action paths

`findMigrationForeignKeyActionPaths` compares caller-normalized complete foreign key
inventories for explicitly supplied schema-qualified deletion roots. It follows only
explicit `ON DELETE CASCADE` relationships from a referenced table to its referencing
table. At every reached referenced table, `NO ACTION` and `RESTRICT` relationships are
terminal restrictive edges. `SET NULL` and `SET DEFAULT` do not propagate and are not
reported as restrictive findings.

The helper reports a restrictive edge only when it was not reachable from the same root
in the before inventory. Thus an unchanged restriction can become a finding when a new
cascade makes its referenced table reachable. Each finding carries the deletion root,
referenced and referencing tables, the complete constraint identity, action, sorted
migration sources, and a shortest cascade witness. Equal length witnesses are selected
by a stable lexicographic ordering of schema-qualified steps. Parallel constraints remain
distinct; table and constraint identities include schemas. Cycles terminate, and a
restrictive edge ends that path. A root that occurs nowhere in the after inventory is
listed under `unresolvedRoots`; an empty but present root table remains resolvable when
it occurs as an endpoint in a foreign key.

Both inventories are validated even when incomplete. If either completeness flag is
false, the result is inconclusive and contains no findings or unresolved roots. The
helper does not infer table contents, assess actual deletion failure, or predict whether
rows exist. It cannot determine the existence of a table that has no foreign key
endpoint because callers provide no table inventory.

Inputs are limited to 10,000 foreign keys per inventory, 64 columns per constraint,
1,000 unique roots, 100 unique source references and 256-character identifiers. Source
paths are limited to 512 characters. Traversal inspections and findings are each capped
at 250,000 and 10,000. Invalid, incomplete, conflicting or over-limit inputs throw or
return inconclusive as described; results are deterministic and inputs are not mutated.
The evidence ceiling is `static_tool`. Callers must establish normalization, explicit
actions, source attribution and inventory completeness. This standalone internal module
does no SQL parsing, I/O, database access or runtime activation, and is not exported by
the package barrel.
