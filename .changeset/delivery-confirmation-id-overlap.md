---
'@ctr/worker': patch
---

Reject `resolveDeliveryAttempt` confirmations whose `attemptId` matches a different unresolved request ID so confirming one pending request cannot implicitly settle another.
