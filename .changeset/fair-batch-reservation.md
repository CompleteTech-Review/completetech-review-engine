---
'@ctr/queue': minor
---

Add an internal process-local `FairBatchCoordinator` that serializes `planFairDispatchBatch` selection against live global and endpoint reservations with exactly-once release and duplicate active ID rejection.
