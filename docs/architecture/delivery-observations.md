# Delivery observations

The worker's `observeDeliveries` accepts an array listing function compatible
with `@ctr/github-app`'s `listDeliveries` and a status sink. The opt-in
`observeDeliveriesWithCompleteness` accepts the internal typed reader shape
`{ deliveries, complete }`, matching the GitHub client's bounded completeness
seam. Both use the same observation and sink logic. They read Review and Planner
independently and sequentially: the client admits only one active listing per
process. A rejected read is reported for that app and does not prevent the other
read. Each returned item is reduced to app, numeric delivery ID, delivery time,
status code and redelivery flag before it reaches the sink.

A truncated successful read is reported as `read: 'truncated'`; a complete read
is `read: 'ok'`, and a rejected read is `read: 'failed'`. Truncated listings still
contribute every validated returned row to observations and sink writes. A 2xx
status is successful; every other status, including zero, is reported in
`unsuccessful`, even if the sink write fails. Sink errors are counted and do not
stop remaining writes. Error contents are not returned. These states describe
only what happened for each read; omissions never imply delivery attempts or
success.

The sink must implement idempotent replay keyed by the pair `(app, id)`; the
worker submits each observation, including duplicates and repeated runs. Counts
are per returned item and successful sink call, not counts of distinct durable
rows. The sink owns conflict, ordering and concurrency semantics for changed
observations of the same ID. No durable implementation is supplied here.

A successful list is only a bounded snapshot: the existing client reads at most
three pages. The array path does not report truncation; callers that need this
distinction can use the opt-in completeness reader. Empty results, failed reads,
and even nonempty results with no unsuccessful statuses do not establish overall
health or completeness. Failures during listing yield no partial data from that
client. A sink failure may have committed before reporting an error, so retry
safely with an idempotent sink.

The current tenant-scoped `delivery_reconciliations` table requires a trusted
tenant and an existing ingress delivery reference. App-level numeric delivery
IDs alone provide neither; this function does not write that table. Tenant
mapping, an authorized durable sink and its provisioning, live app credentials
and acceptance, scheduling, redelivery, backoff and alerts remain separate work.
Rollback consists of removing the unused worker function and its caller, if any.
