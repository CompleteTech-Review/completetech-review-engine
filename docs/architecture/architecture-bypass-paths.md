# Offline architecture bypass paths

`compareArchitectureBypassPaths` compares caller supplied, complete directed
graphs using the `ImportModule` shape used by architecture transitive impact.
Callers select a source, destination and a set of allowed intermediary module
identities. A bypass is a source to destination path that does not visit any
allowed intermediary. The result includes the lexically deterministic shortest
head witness only when such a path is absent in base and present in head.
Ordinary reachability is not the comparison: a compliant path may exist in both
graphs while a newly added bypass is still reported.

Both graph endpoints must have records, every edge target must have a record,
and module records and allowed intermediary identities must be unique. Names
are case sensitive safe relative identifiers up to 512 characters. Each graph
accepts at most 1,000 modules and 10,000 edge entries; the intermediary set is
limited to 1,000. Duplicate edges are collapsed. Inputs are not mutated. Missing
endpoints, malformed or incomplete graphs, and invalid requests are rejected
with a fixed error. The source and destination must differ.

Traversal is bounded by the validated graph size and breadth first search. Each
node is visited at most once per snapshot. Sorted adjacency gives stable
tie-breaking among equal length paths; cycles cannot repeat nodes in the
witness. An absent witness is returned as `null`.

The evidence ceiling is `static_tool`. This helper does not extract imports,
establish snapshot completeness or identity consistency, decide which
intermediaries are required, execute tools, or authenticate graph provenance.
An integration must provide and authenticate the snapshots and caller-selected
policy inputs. No routing or extraction behavior is changed.
