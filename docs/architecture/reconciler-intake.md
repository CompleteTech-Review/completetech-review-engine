# Planning reconciler intake

The internal `apps/api/src/reconciler-intake.ts` adapter verifies GitHub's
`X-Hub-Signature-256` over the exact raw request bytes with `verifyWebhookSignatureKey`.
Its caller injects only the dedicated planning reconciler key generations. Review and
Tech Writer identities and keys are outside this adapter. An absent, malformed or
nonmatching signature returns `rejected` without calling the enqueue port.

A verified delivery is passed to `ReconcilerEnqueueOncePort` with the injected app
identity, delivery ID and a copy of the original bytes. The port must atomically deduplicate
on the pair `(appIdentity, deliveryId)` and persist the accepted delivery and enqueue
intent as one durable transaction. It must return `duplicate` only when that same scoped
identity is already committed. A uniqueness check followed by a separate enqueue is not
sufficient: concurrent redeliveries could both enqueue, and a crash between persistence
and enqueue could lose work. The port must survive process restart and resolve retries
idempotently. Those guarantees are requirements of a future implementation, not guarantees
provided by this in-memory adapter.

`limits.maxAttempts` is supplied by the caller, must be an integer from 1 through 16, and
counts the initial attempt. Port errors are retried immediately until the limit; successful
enqueue or duplicate results stop retries. Exhaustion returns `dead-letter` as a bounded
decision. No dead-letter queue is created or written here: a future durable port/consumer
must persist the terminal decision and route it to a dead-letter destination atomically or
with its own recoverable outbox. The adapter does not sleep or provide delayed backoff.

This is an internal contract only. It adds no route, app registration, secret configuration,
schema, or real queue. Tests use a local fake to cover signature refusal, identity
separation, duplicate and concurrent redelivery, retry recovery, and exhaustion. Live App
registration, durable persistence, restart recovery and actual dead-letter delivery remain
unverified and require the respective app/runtime owners.
