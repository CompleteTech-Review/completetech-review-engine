# SQS transport and durable ingress

`@ctr/queue` exposes an SQS client with bounded, versioned opaque references. It
connects to the bounded [durable ingress runtime](durable-webhook-ingress.md);
the [local synthetic reference consumer](../operations/queue-temporal-reference.md)
connects review references to immutable snapshot admission and verified Temporal handoff.
A shared production processing consumer remains separate work. Successful send requires a bounded
nonempty service MessageId and the exact MD5 checksum of the encoded reference.
The adapter verifies these fields even when an injected SDK disables its checksum
middleware. An incomplete or mismatched confirmation remains an unknown outcome,
and retries can duplicate messages. Consumers must make effects idempotent and delete using the latest
receipt only after processing succeeds. Never put webhook bodies or secrets in
references or diagnostics. Configure the region, queue URL, deadline and retry
limit explicitly. Inject an SDK client to use a local endpoint and test credentials.

The local compose stack pins LocalStack 4.2.0. CI runs synthetic queue contracts
against that local service, including poison-message redrive. Client restart is
not server persistence and emulation does not prove AWS durability or alert
delivery. Deployed queue infrastructure, operator alert routing, production processing
consumers and production durability remain future work. HTTP acceptance is limited
to the explicitly configured local reference runtime; AWS activation is unavailable
until deployment and workload qualification. Revert this package and its CI/compose wiring
together to roll back; no deployed queue is created by this change.

Receive returns valid deliveries separately from rejected entries. A rejected
entry carries only its receipt when available; callers can quarantine or delete
it without exposing its body. A missing receipt cannot be deleted. An owned
client uses HTTPS and a canonical region-matched standard SQS URL; injected
clients own their endpoint, credentials, retry settings and lifecycle. Configure
injected local clients with loopback and fake credentials only. `close()` destroys
only an owned client. The operation deadline covers all SDK attempts; long polls
require five seconds of headroom. Once dispatched, timeout, cancellation,
transport and service errors leave the outcome unknown; diagnostics contain no
raw error text. Delete only after successful processing, using the latest receipt;
repeating delete with the same receipt may succeed without deleting a later copy.
Consumers must handle duplicate delivery and idempotent effects.

Canonical handoff preparation covers every unique constraint when equal first
preparations race: the run primary key, tenant-bound run key and deterministic
workflow ID. It then locks and verifies the stored tenant, canonical input digest
and queue topology before retaining the delivery receipt. Conflicting input or
topology fails without changing the canonical handoff or linking that receipt.
