# Reconciler retry identity

`receiveReconcilerDelivery` snapshots the validated attempt limit, app identity,
delivery ID, enqueue port and exact request bytes before it starts asynchronous
work. Signature verification uses that byte snapshot. Every enqueue attempt gets
its own copy of the verified bytes, and all attempts use the same snapshotted
`(appIdentity, deliveryId)` pair and port, even if the caller later changes its
input object or buffer.

The enqueue port must atomically deduplicate on `(appIdentity, deliveryId)`. If
the first request commits but its response is lost, a retry with the same scoped
identity returns `duplicate`; it cannot become a different delivery through
caller mutation. Repeated port failures stop at the snapshotted `maxAttempts`
value, including the initial attempt, and return `dead-letter` as a bounded
decision.

This remains an in-memory adapter contract. It does not register a route, provide
durable queue provisioning, or implement persistence, delayed backoff or a
dead-letter destination. Those runtime guarantees remain with the durable port
and its owners.
