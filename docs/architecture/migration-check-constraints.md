# Migration CHECK constraint comparison

`compareMigrationCheckConstraints` compares caller-normalized inventories of named
CHECK constraints by schema, table and constraint name. Callers supply opaque
expression fingerprints and their normalization version; raw expressions are not
accepted or retained. A changed fingerprint under the same identity is reported as
an expression change, while missing identities are reported as additions or
removals.

Both inventories must be complete before additions, removals or expression changes
are confirmed. Missing fingerprints, incompatible normalization versions and
contradictory duplicate identities produce insufficient-evidence diagnostics and
block a conclusion for that identity. An unresolved identity blocks conclusions
only for named identities matching every identity component that was supplied;
unrelated identities can still be compared. Identical duplicate records collapse.
Output ordering and migration source coordinates are deterministic.

The helper does not parse SQL, connect to a database, evaluate expressions or
assert that a change weakens enforcement. Its provenance ceiling is `static_tool`;
this does not prove a tool ran or establish trusted source attribution.
