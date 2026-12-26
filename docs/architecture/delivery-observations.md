# Delivery observations

The worker's `observeDeliveries` accepts a listing function compatible with
`@ctr/github-app`'s `listDeliveries` and a status sink. It reads Review and
Planner independently and sequentially: the existing client admits only one
active listing per process. A rejected read is reported for that app and does
not prevent the other read. Each returned item is reduced to app, numeric delivery
ID, delivery time, status code and redelivery flag before it reaches the sink.
A 2xx status is successful; every other status, including zero, is reported in
`unsuccessful`, even if the sink write fails. Sink errors are counted and do not
stop remaining writes. Error contents are not returned.

The sink must implement idempotent replay keyed by the pair `(app, id)`; the
worker submits each observation, including duplicates and repeated runs. Counts
are per returned item and successful sink call, not counts of distinct durable
rows. The sink owns conflict, ordering and concurrency semantics for changed
observations of the same ID. No durable implementation is supplied here.

A successful list is only a bounded snapshot: the existing client reads at most
three pages and does not report truncation. Empty results, failed reads, and even
nonempty results with no unsuccessful statuses do not establish overall health
or completeness. Failures during listing yield no partial data from that client.
A sink failure may have committed before reporting an error, so retry safely with
an idempotent sink.

The current tenant-scoped `delivery_reconciliations` table requires a trusted
tenant and an existing ingress delivery reference. App-level numeric delivery
IDs alone provide neither; this function does not write that table. Tenant
mapping, an authorized durable sink and its provisioning, live app credentials
and acceptance, scheduling, redelivery, backoff and alerts remain separate work.
Rollback consists of removing the unused worker function and its caller, if any.
