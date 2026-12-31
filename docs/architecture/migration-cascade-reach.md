# Migration cascade reach

`compareMigrationCascadeReach` extends DataGuard's direct foreign key action comparison
with offline analysis of potential transitive `ON DELETE CASCADE` reachability across
caller-normalized, complete before and after `ForeignKeyDefinition` inventories.

Tables are identified by exact, case-sensitive schema-qualified names `(schema, table)` so
equal table and constraint names in different schemas remain separate. Only explicit
`ON DELETE CASCADE` edges are followed, directed from the referenced parent table to the
referencing child table. `ON UPDATE` actions alone never create cascade edges.

A table is considered retained when it appears in both snapshots (as either a referencing
or referenced table). For each retained root table, the comparator finds all retained
descendant tables that were not reachable from that root in the `before` cascade graph
(including through any unchanged alternate route) and are reachable in the `after` cascade
graph through a shortest path of at least two `ON DELETE CASCADE` edges. Direct single-edge
reachability is excluded. Each reported `new-transitive-delete-cascade` diagnostic records
the retained root, retained descendant, one deterministic shortest constraint path (chosen
by breadth-first search over outgoing edges sorted by full foreign key identity), and the
sorted migration source references. Cycles and self references terminate cleanly without
reporting a root as its own descendant.

Only explicit SQL referential actions are accepted: `NO ACTION`, `RESTRICT`, `CASCADE`,
`SET NULL` and `SET DEFAULT`. Incomplete snapshots, duplicate `(schema, table, constraint)`
names within a snapshot, retargeted or reordered constraint identities across snapshots,
malformed sources, sparse arrays and invalid identifiers throw instead of producing
definitive claims.

Each inventory is limited to 10,000 foreign keys, each composite key to 64 columns with
matching local and referenced lengths and unique local column names, identifiers to 256
characters, source references to 100 unique paths of at most 512 characters and positive
line numbers, traversal to depth 64 and 100,000 inspected edges across the run, and output
to 10,000 diagnostics. Exceeding any bound throws an error rather than truncating results.
Diagnostics are sorted by `(root.schema, root.table, descendant.schema, descendant.table)`;
inputs are not mutated and no I/O is performed.

Diagnostics describe potential delete propagation only. The helper performs no SQL parsing,
no database execution and no row-loss estimation. Caller-supplied source references and
inventory completeness must be verified by the caller. Validator provenance sets a maximum
evidence level of `static_tool`; it does not establish that a tool ran or authorize an
evidence assignment.

This standalone helper is not exported or integrated into the runtime or DataGuard
manifest. Runtime and tool-pack owners must establish trusted provenance, pin and
integrate execution, and validate the live path. SQLFluff, sandbox execution, manifest
changes and CI ingestion remain outside this component; the issue's baseline execution
criterion remains open. No live test or CI review was performed.
