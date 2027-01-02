---
'@ctr/worker': patch
---

Normalize repeated inventory observations by complete run binding and synchronize observation in `createSynchronizeCancelReplay`, and refuse conflicting order evidence for the same run binding before starting cancellations.
