# Planner edge retry bounded graph oracle

The planner edge ordering suite includes a deterministic bounded oracle for the existing `planEdgeOrdering` and `prepareEdgeInventoryHandoff` behavior. The oracle computes reachability with a small depth first search over the combined observed and proposed edges. It does not call the production topological sort.

## Fixture assumptions

The exhaustive fixture uses three mapped issues (`A`, `B`, and `C`), all six possible non-self directed pairs, and enumerates each pair as absent, observed, or proposed. It runs the full partition set independently for `sub_issue` and `blocked_by`. Acceptance means the combined graph is acyclic per edge kind, and a sub-issue child has at most one distinct parent. The expected scheduled batch is the proposed set minus edges already observed, sorted by the public ordering contract.

Every accepted result is replayed with every prefix of that scheduled batch added to the observed inventory. The next batch must contain only the suffix. Additional fixtures prove a cycle through an unplanned issue is rejected, the two edge kinds have separate cycle graphs, and conflicting sub-issue parents are rejected.

The handoff fixture first supplies a started but unresolved issue write and confirms its edge is withheld. Once matching issue readback is supplied, the edge becomes eligible and a readback inventory replay suppresses it.

## Limits

This is an offline, bounded property check, not a proof for arbitrary graph sizes or a GitHub integration test. The fixtures model a complete inventory snapshot and valid caller supplied approval, bindings, and readback evidence. Live pagination completeness, approval authentication, concurrent repository changes, write ordering and GitHub API behavior remain integration responsibilities.
