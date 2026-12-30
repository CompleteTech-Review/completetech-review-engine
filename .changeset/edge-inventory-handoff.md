---
'@ctr/planner': patch
---

Add offline edge inventory handoff helper to prepare `planEdgeOrdering` from verified `projectPartialWriteReceipt` issue readbacks, returning explicit unresolved edges when an endpoint is still pending.
