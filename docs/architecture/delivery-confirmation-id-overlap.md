# Delivery confirmation ID overlap

When `resolveDeliveryAttempt` settles a pending request, it must not append an
attempt whose `attemptId` equals a different pending ID in
`unresolvedRequestIds`.

## Why

`decideDeliveryRedrive` treats an unresolved request ID as settled once any
recorded attempt carries the same `attemptId`. If confirming pending request `A`
were allowed to append an attempt with `attemptId = B` while `B` is still in
`unresolvedRequestIds`, `A` would be removed from the pending list and `B` would
implicitly appear settled even though `B` was never confirmed. That could trigger
a premature redelivery send or count an unconfirmed failure.

## Invariant

When `confirmation.requestId` is pending and `confirmation.attempt.attemptId` is
not yet recorded in `history.attempts`, `resolveDeliveryAttempt` rejects the
transition with `Attempt identity matches another unresolved request` before
returning new history if both of the following hold:

- `confirmation.attempt.attemptId !== confirmation.requestId`
- `history.unresolvedRequestIds.includes(confirmation.attempt.attemptId)`

Legitimate cases remain unchanged:

- Same-ID settlement (`attemptId === requestId`) removes the pending request and
  records the attempt (or clears a stale pending entry if the identical attempt
  is already recorded).
- Exact duplicate replay of an already-settled request returns an equivalent
  copy without appending another attempt.
- Distinct request and attempt IDs are accepted as long as `attemptId` does not
  match another unresolved request ID or conflict with a recorded attempt.

Offline tests in
`apps/worker/test/delivery-confirmation-id-overlap.test.ts` cover both overlap
orders, verify that input evidence stays unchanged on rejection, feed the
remaining history through `decideDeliveryRedrive`, `sweepDeliveries`, and
`createClaimAndRedrive` past backoff with no premature send or extra failure,
and include an independent app (`planner`) sharing the same delivery number.

Storage, alert thresholds, and transport are unchanged. Rollback is to revert
this change, its test, this note, and the changeset.
