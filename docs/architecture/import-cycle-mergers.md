# Offline import cycle mergers

`compareImportCycleMergers` compares two complete caller-normalized directed
module graphs. It uses the same module names, limits, duplicate-edge handling,
unresolved-target rejection, and input immutability contract as
`compareImportCycles`: at most 1,000 modules and 10,000 import entries per
snapshot. It does not extract imports, establish graph completeness, or verify
provenance.

The comparison finds cyclic strongly connected components (SCCs) in the base
graph, including singleton self loops, then compares them with cyclic head SCCs.
When a head SCC contains at least two distinct former cyclic SCCs, it reports a
merger with the head modules, sorted former groups, and a deterministic closed
path through those groups. The path follows actual head edges and returns to its
starting group, so it shows how the newly connected groups participate in one
cycle without listing every cycle. When exactly one former cyclic SCC gains
modules that were outside all prior cyclic groups, it is reported as growth
instead. A one-way connection between old SCCs remains separate; a new cycle
made only from previously acyclic modules is not a merger or growth finding.

Names, components, groups and edges are sorted, and paths use breadth-first
search over sorted edges, making output stable when input records or imports are
shuffled. The result carries a `static_tool` evidence ceiling. This is graph
comparison only: integrations remain responsible for authenticating source,
complete snapshots, tool execution, and evidence attribution. The helper is
internal and does not change package exports, graph extraction, or rendering.
