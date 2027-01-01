# Poison receipt handling across restarts

`apps/worker/test/poison-receipt-restart.test.ts` extends the deterministic
polling pattern from
[`apps/worker/test/queue-receipt-turnover.test.ts`](../../apps/worker/test/queue-receipt-turnover.test.ts)
to trace a rejected queue entry across successive `pollOnce` calls and fresh
orchestrator instances.

## What the test exercises

The test uses a local in-memory `QueueConsumerPort` stand-in with a fake clock:

- Rotates the receipt handle on every receive (`poison-receipt-1`,
  `poison-receipt-2`, `poison-receipt-3`) and tracks previously issued receipts
  as stale.
- Advances message visibility with the fake clock using the requested
  `visibilitySeconds` on receive and the 30-second backoff requested by
  `pollOnce` when a rejected receipt is present.
- Models an explicit `maxReceiveCount` redrive threshold inside the stand-in,
  moving the rejected entry to an internal dead-letter list once visibility
  expires at or past that threshold.
- Interleaves a valid opaque review reference and verifies it is admitted,
  started, confirmed, and deleted independently while the rejected entry stays
  unacknowledged.
- Exercises a lost visibility acknowledgement (the worker returns
  `unavailable` with `handoff_failed` and the stand-in retains the receive-time
  visibility deadline) and a missing receipt on a rejected delivery (the worker
  returns `unavailable` with `invalid_delivery` without calling
  `changeVisibility` or `delete`).
- Asserts that the worker never deletes a poison entry, never reuses a stale
  receipt, never calls handoff store, admission, or workflow services for
  rejected input, and never exposes raw message bodies in `pollOnce` results.

## Scope and limits

Queue redrive in this test belongs strictly to the in-memory stand-in, not to
the worker. This is a deterministic port-level exercise with no AWS or Docker
dependencies. It does not prove broker durability across service restarts, live
SQS dead-letter queue behavior, or external alert delivery to operators.
