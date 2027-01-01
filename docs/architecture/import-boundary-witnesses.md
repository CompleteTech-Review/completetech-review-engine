# Offline import boundary witnesses

`compareImportBoundaryWitnesses` compares two caller-normalized directed module
graphs and explicit sets of forbidden origins and destinations. For each pair,
it reports a witness only when the destination was unreachable from the origin
in `base` and is reachable in `head`. A one-edge witness is a `direct` violation;
a longer witness is `indirect`. Existing reachability stays existing even when
its shortest witness changes. Removed reachability is omitted.

Each graph has a `complete` flag and module records with direct imports. Complete
graphs require a record for every imported module, including leaves. If either
graph is marked incomplete, the result has `complete: false` and no violations:
unresolved evidence cannot prove newly reachable pairs. Module identities are
case-sensitive safe relative identifiers up to 512 characters, with no empty,
`.` or `..` path segments. Each graph accepts at most 1,000 modules and 10,000
import entries, counting duplicates. Duplicate edges are collapsed; duplicate
module records and duplicate or malformed origin/destination identities are
rejected. Inputs are not mutated. Invalid normalized input fails with the fixed
error `invalid normalized input`.

Reverse-independent breadth first searches find shortest witnesses. Sorted
neighbors select the lexically first chain among equal-length routes, and output
pairs are sorted by origin then destination. Cycles cannot repeat nodes in a
witness. Newly added origin modules can be evaluated as previously unreachable;
origins absent from `head` produce no pair. Destinations absent from `head` are
unreachable and produce no pair.

The result carries a `static_tool` evidence ceiling, not execution provenance or
a claim that a tool ran. This helper does not discover packages, parse source,
extract imports, establish graph completeness or identity consistency, execute
dependency tools, or create architectural policy. A trusted integration must
supply the explicit sets and authenticated complete snapshots before relying on
findings. No live repository, GitHub, source extraction, tool execution, or
agent integration is performed here.
