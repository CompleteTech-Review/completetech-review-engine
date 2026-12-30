# Planner edge readback

`readbackPlannerEdges` completes the offline edge handoff after a fresh repository inventory is available. It receives the result of `prepareEdgeInventoryHandoff`, the same approved edge list, and the fresh complete inventory.

The helper calls `planEdgeOrdering` with the verified issue identities and all approved edges whose endpoints were read back. That preserves the existing checks for repository binding, identity uniqueness, relationship direction, duplicate edges, parent conflicts, and cycles. Edges present in the snapshot are returned as `presentEdges`; approved edges absent from it are `outstandingEdges`. Unrelated observed relationships are retained by the inventory and do not appear in either result list.

Edges whose issue endpoints remain pending are returned unchanged under `unresolvedEdges`, including each missing issue key. A submitted edge is never treated as present without an exact kind and direction match in the fresh inventory. Replaying with an inventory containing every approved edge returns an empty `outstandingEdges` list.

This is an internal, offline helper. It does not authenticate approval, fetch inventories, write relationships, or delete existing edges.
