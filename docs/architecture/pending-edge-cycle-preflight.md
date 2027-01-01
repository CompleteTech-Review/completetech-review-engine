# Pending edge cycle preflight

`prepareEdgeInventoryHandoff` previously passed only `resolvableEdges` to `planEdgeOrdering`. When an approved plan already contained a cycle or conflicting `sub_issue` parent involving a pending or remaining issue key, it could still return a partial `readyEdges` batch.

## Change

- Extracted shared graph construction and cycle detection inside `packages/planner/src/plan-edge-ordering.ts` (`addGraphEdge`, `assertAcyclic`, and `evaluateEdgePlan`).
- Added `planPartialEdgeOrdering(repository, identities, unresolvedKeys, approved, inventory)` to reuse the same repository, inventory completeness, edge kind direction, parent uniqueness, and cycle checks across the entire known plan without changing `planEdgeOrdering`.
- Tagged observed IDs (`id:<id>`) and unresolved issue keys (`key:<key>`) separately so an unresolved key can never collide with an observed ID that happens to share the same string, and no remote IDs are invented.
- Joined verified issue keys to their actual observed IDs before inserting edges into the per-kind graphs (`sub_issue` and `blocked_by`).
- Updated `prepareEdgeInventoryHandoff` to pass `normalizedEdges` and `pendingIssueKeys` to `planPartialEdgeOrdering`, failing before returning any `readyEdges` when the full proposed graph has a cycle or conflicting parent.

## Verification scope

- All checks run offline against deterministic fixtures in `packages/planner/test/pending-edge-cycle-preflight.test.ts` alongside the existing edge handoff and ordering tests.
- Live GitHub writes, inventory fetching, and end-to-end rate-limit pacing remain out of scope for this offline helper.
