---
'@ctr/worker': patch
---

Add pure `resolveDeliveryAttempt` transition to settle a claimed redelivery request into confirmed `DeliveryHistory` under the caller's delivery lock.
