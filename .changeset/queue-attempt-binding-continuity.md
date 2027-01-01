---
'@ctr/worker': patch
---

Preserve and verify the checked workflow handoff binding and allowed state
transitions across `store.markAttempted` before calling Temporal or deleting
the queue message. Inconsistent attempts fail through the existing recoverable
`handoff_failed` path without acknowledging the delivery.
