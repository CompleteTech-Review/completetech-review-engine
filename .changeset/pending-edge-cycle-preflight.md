---
'@ctr/planner': patch
---

Validate the full proposed edge graph—including pending and remaining issue keys—before `prepareEdgeInventoryHandoff` returns any `readyEdges`, keeping unresolved keys distinct from observed IDs and reusing the shared graph validator in `plan-edge-ordering.ts`.
