# Delivery confirmation commit

`commitDeliveryConfirmation` settles trusted completed attempt evidence while
holding the same `(app, deliveryId)` lock used by `createClaimAndRedrive`. It
reads authoritative history and the clock inside that lock, validates the
request and attempt through `resolveDeliveryAttempt`, then asks the injected
store to atomically save the revised history and both directions of the
request/attempt association.

The association is durable evidence of attribution. An identical request and
attempt pair is an idempotent replay, including after process restart. Reusing
an attempt for another request or a request for another attempt is rejected.
If the atomic write fails, the unresolved request remains in history and
continues to block retries. A sender acknowledgment is never passed to this
handler as confirmation; callers must supply a trusted completed `failed` or
`succeeded` outcome.

The confirmation and claim store must share the same lock implementation and
key. The in-memory test store exercises their contention, backoff after a
confirmed failure, retry cessation after success, and app isolation. This
module does not activate a scheduler, make REST calls, or provide a production
database implementation or migration.
