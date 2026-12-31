# Offline import first-hop alternative loss

`compareImportShortestAlternativeLoss` compares two complete caller-normalized
direct import graphs for caller-selected `(entrypoint, target)` pairs. It reports
a pair only when the target remains reachable in the after graph, more than one
distinct immediate dependency reached it before, and exactly one does after. The
entrypoint cannot occur again within a witness path. A direct import counts as
the target itself being a first hop. Duplicate imports count once.

Module identities use case-sensitive safe relative names up to 512 characters.
Each graph allows at most 1,000 modules and 10,000 import entries, including
duplicates. Pairs must be unique, have distinct endpoints present in both
graphs, and number between 1 and 1,000. Every import target must be defined in
its graph. Malformed, incomplete, sparse, duplicate, or oversized inputs throw
`invalid normalized input`. Inputs are not modified. Witnesses use breadth-first
search over sorted edges, so they are shortest and deterministic. Traversal is
capped at 2,000,000 examined edges across the comparison; exceeding the cap
rejects the input with the same fixed error.

Surviving and lost first hops and their witnesses are sorted by first-hop name;
findings are sorted by entrypoint and target. Total loss of target reachability
is omitted. This measures independent immediate dependencies only. It does not
claim vertex-disjoint paths, assess architectural policy, extract source imports,
or authenticate graph completeness or provenance. Results carry a `static_tool`
evidence ceiling. A trusted integration must establish source attribution,
snapshot completeness, and tool execution separately.
