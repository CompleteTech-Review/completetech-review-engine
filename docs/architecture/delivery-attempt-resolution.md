# Delivery attempt resolution

`resolveDeliveryAttempt` is a pure offline transition from a claimed pending
redelivery request to confirmed `DeliveryHistory`. The caller must hold the
atomic lock for `(app, deliveryId)`, read the current authoritative history under
that lock, supply a trusted association between the app, delivery, request and
completed attempt, and persist the returned history before releasing the lock.

The function validates the lock scope, clock bound, request identity, existing
history, and confirmed attempt evidence. A confirmation for a different app or
delivery ID is rejected without mutation. Only a completed `failed` or
`succeeded` outcome with a nonnegative integer completion time at or before `now`
is accepted; a submission acknowledgment alone cannot establish an outcome.

When the confirmation matches a pending request in `unresolvedRequestIds`:

- Only that matching request ID is removed; unrelated pending requests and prior
  attempts are preserved.
- A new confirmed attempt is appended to a fresh `attempts` array without
  mutating the input history.
- If the same `attemptId` is already recorded with conflicting fields, or belongs
  to a different prior attempt while the request is still pending, the transition
  is rejected.
- If the request is already settled and the same attempt is identically recorded,
  the duplicate confirmation returns an equivalent copy without adding another
  attempt.
- If the pending request still carries the same ID as an identically recorded
  attempt, only the stale pending entry is cleared.

Offline tests in `apps/worker/test/delivery-attempt-resolution.test.ts` compose
`createClaimAndRedrive`, `resolveDeliveryAttempt`, and `decideDeliveryRedrive`
with an in-memory recording store. They verify that acknowledgment alone leaves a
request unresolved, that duplicate confirmations are idempotent, that wrong-app
and conflicting evidence are rejected without mutation, that the third confirmed
failure sets `alert: true`, that a later success ends scheduling, and that a
still ambiguous submission blocks retries.

Storage implementation, cross-process locking, identity discovery from GitHub
deliveries, REST redelivery transport, alert routing, operating retry defaults,
and live verification remain outside this change and require separate work and
owner authorization. Rollback is to remove `delivery-attempt-resolution.ts`, its
test, this note, and the changeset.
