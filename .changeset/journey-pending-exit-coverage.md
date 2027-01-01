---
'@ctr/evidence': patch
---

Add an internal JourneyWise pending-state exit coverage comparator that detects retained reachable pending states losing every completion or failure exit while still allowing a cancel action, with bounded traversal, deterministic former exit paths, and `model_inferred` provenance.
