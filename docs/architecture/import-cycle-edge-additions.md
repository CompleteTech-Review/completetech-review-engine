# Offline import cycle edge additions

`compareImportCycleEdgeAdditions` accepts the same complete normalized directed
graph contract as `compareImportCycles`: each module appears once, every import
target has a module record, names use the same safe identifier rules, snapshots
contain at most 1,000 modules and 10,000 import entries, and duplicate edges are
collapsed. Inputs are not modified. The helper does not extract imports or
authenticate graph provenance.

The result lists each newly introduced directed edge that belongs to a cycle in
the head graph. Each entry includes that edge followed by a deterministic
shortest return path, producing a bounded directed cycle witness. Sorted module
names and adjacency lists make ties stable. Self imports produce a two-item
witness. New one-way edges without a return path are omitted.

This complements component-level `compareImportCycles`: a newly added chord can
create a cycle without changing the strongly connected component membership, so
component comparison alone does not expose that edge. Edge comparison reports
the added cyclic edge even when its containing component was already cyclic.
Neither helper decides whether an import is prohibited.

Return-path searches share a 50,000-edge traversal work budget. If it is
exceeded, the result has `status: "budget_exceeded"` and an empty additions
array; no partial result is presented as complete. A completed result has
`status: "complete"`, including when no qualifying edge exists. Results carry a
`static_tool` evidence ceiling only. A trusted integration must separately
establish graph completeness, source identity and tool execution before making
stronger claims. This helper does not run a dependency tool or extract source.
