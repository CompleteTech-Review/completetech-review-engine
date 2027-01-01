---
'@ctr/worker': minor
---

Add `createDeliveryAlertPendingRetry`, an opt-in internal adapter around `DeliverySweepInput.notifyAlert` and an injected `PendingDeliveryAlertStore`, to retain failed alert snapshots and drain them in bounded batches independently of redrives without changing destinations, credentials, or worker startup.
