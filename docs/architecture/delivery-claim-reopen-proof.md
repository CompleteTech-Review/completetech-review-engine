# Delivery claim reopen proof

`apps/worker/test/delivery-claim-reopen-proof.test.ts` exercises the real
`createClaimAndRedrive` callback, `sweepDeliveries`, and
`resolveDeliveryAttempt` across a simulated loss of the worker process. It
uses a test-only `DeliveryClaimStore` backed by a temporary Node `node:sqlite`
file with separate database handles and scoped tables for confirmed attempts
and unresolved requests:

- `delivery_attempts` keyed by `(app, delivery_id, attempt_id)`
- `delivery_unresolved_requests` keyed by `(app, delivery_id, request_id)`

Both tables enforce `STRICT` typing and CHECK constraints limiting `app` to
`'review'` or `'planner'`, `delivery_id` to positive integers, `completed_at`
to nonnegative integers, and `outcome` to `'failed'` or `'succeeded'`. Every
claim and confirmation runs inside a `BEGIN IMMEDIATE` / `COMMIT` transaction
that rolls back on error.

## What the restart proof demonstrates

1. **Claim commit followed by worker loss before acknowledgement**: Handle 1
   commits an unresolved claim for `review` delivery `9101` through
   `createClaimAndRedrive`. The recording sender closes Handle 1 and throws
   before returning `'acknowledged'`, leaving the unresolved row durably on disk.
2. **Elapsed backoff alone cannot dispatch again**: Handle 2 reopens the same
   SQLite file and reconstructs `sweepDeliveries` and `createClaimAndRedrive`
   with the deterministic clock advanced far past `maxDelayMs`. `review`
   delivery `9101` remains unavailable with no second send, both during the
   sweep and on a direct `claimAndRedrive` call.
3. **Exact retry boundary and third-failure alert**: After matching failure
   evidence for the unresolved request is committed via `resolveDeliveryAttempt`
   (recording the third confirmed failure at `7,100,000 ms` with capped delay
   `600,000 ms`), sweeping at `7,699,999 ms` reports the alert condition
   (`failureCount: 3`) without retrying. Sweeping at exactly `7,700,000 ms`
   reports the alert condition and dispatches the next request.
4. **Suppression after success**: Resolving that retry request as `'succeeded'`
   via `resolveDeliveryAttempt` suppresses further redeliveries and unavailable
   counts on subsequent sweeps even after `maxDelayMs` elapses. Because
   `decideDeliveryRedrive` computes `alert: failureCount >= 3` independently of
   `kind: 'succeeded'`, the historical third-failure alert condition
   (`failureCount: 3`) continues to be reported.
5. **Rolled-back claims leave no durable lock or row**: When persistence throws
   after inserting an unresolved row but before `COMMIT`, SQLite rolls back the
   transaction. The sender is never called, and a reopened handle sees an empty
   unresolved list and dispatches cleanly.
6. **App isolation for identical numeric delivery IDs**: `review` and `planner`
   both use delivery ID `9101` across separate SQLite handles. Unresolved rows
   and confirmations stay scoped by `(app, delivery_id)`, and attempting to
   confirm a `planner` request under the `review` lock fails closed with no
   side effects.

## Limits

- This is an offline test-only proof. No production storage adapter, migration,
  or network call is added.
- A temporary local SQLite file with `DatabaseSync` does not prove PostgreSQL
  transaction isolation, multi-host locking, crash consistency under power
  loss, or durable filesystem fsync semantics in production.
- A recording sender and deterministic clock do not exercise live GitHub REST
  API redelivery, webhook acknowledgement latency, or real alert delivery.
- Matching confirmation evidence is supplied directly to
  `resolveDeliveryAttempt` in the test; the trusted production path that
  correlates a GitHub delivery outcome with a pending `requestId` remains
  outside this proof.
- The owner still needs to provide and validate the production persistent
  `DeliveryClaimStore`, live scheduler wiring, and metric/alert exporters.
