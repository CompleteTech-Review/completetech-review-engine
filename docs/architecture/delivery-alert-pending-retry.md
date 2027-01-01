# Delivery alert pending retry adapter

`createDeliveryAlertPendingRetry` is an opt-in internal adapter around the
existing `DeliverySweepInput.notifyAlert` callback and an injected
`PendingDeliveryAlertStore`. It closes the notification gap when `notifyAlert`
rejects during a sweep and the delivery disappears from the next bounded listing.

## Scope and boundaries

- Destinations, credentials, worker startup, `sweepDeliveries`, and
  `startDeliverySchedule` are unchanged.
- No external notification service or durable store is added by this module.
- Retries never call `claimAndRedrive` or any redelivery sender.

## Acknowledgement and failure semantics

1. **Initial notification (`notifyAlert`)**: Validates and copies
   `{ app, deliveryId, failureCount }`, then invokes the underlying
   `notifyAlert`. If the callback resolves, nothing is enqueued. If it throws or
   rejects, the adapter calls `store.enqueue` with the original snapshot and
   rethrows so `sweepDeliveries` keeps its normal failure handling and
   `alertConditions` count. If `store.enqueue` also fails, a bounded error is
   thrown.
2. **Bounded drain (`drainPending`)**: Reads at most `maxAttempts` (defaulting
   to `maxDrainBatchSize`, which defaults to `50`) pending snapshots from
   `store.list(limit)` and slices defensively to `limit`. For each valid snapshot,
   it calls the underlying `notifyAlert` and only calls `store.acknowledge`
   after `notifyAlert` resolves.
3. **Failure retention**: If either `notifyAlert` or `store.acknowledge` fails
   for a pending entry, `failed` is incremented, the entry remains unacknowledged
   in the store, and draining continues with the next entry. Malformed entries
   from the store are counted as `failed` and are neither sent nor acknowledged.
4. **Overlapping drains**: Concurrent calls to `drainPending()` on the same
   adapter instance do not run in parallel; the overlapping call returns
   immediately with `{ attempted: 0, acknowledged: 0, failed: 0, skippedOverlap: true }`.
5. **No exactly-once guarantee**: External delivery is at-least-once when backed
   by a durable store. If the downstream transport accepts a notification and
   then rejects, or if `store.acknowledge` fails after delivery, a later drain
   may re-send the alert. Consumers requiring deduplication must implement it in
   their store or notification destination.
6. **Recurring conditions**: Recurring sweeps still call `notifyAlert` and count
   `alertConditions` as before. The adapter does not suppress repeat alerts
   across sweeps.
