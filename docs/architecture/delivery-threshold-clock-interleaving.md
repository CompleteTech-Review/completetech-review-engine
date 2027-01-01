# Delivery threshold and retry clock interleaving

`apps/worker/test/delivery-threshold-clock-interleaving.test.ts` replays the
five-minute delivery schedule (`startDeliverySchedule`) with the real
`sweepDeliveries`, `decideDeliveryRedrive`, `createClaimAndRedrive`, and
`resolveDeliveryAttempt` paths over a manual clock and in-memory recording
ports. Both apps (`review` and `planner`) share the same numeric delivery ID
(`9101`) with separate confirmed histories and staggered failure timestamps.

With `baseDelayMs = 300_000` and `maxDelayMs = 1_200_000`, each app begins with
two confirmed failures:

- `review:9101` last failed at `400_000 ms`, placing its next retry at
  `1_000_000 ms`.
- `planner:9101` last failed at `600_000 ms`, placing its next retry at
  `1_200_000 ms`.

## What the local replay establishes

1. **Interval registration**: `startDeliverySchedule` registers a five-minute
   (`300_000 ms`) interval and clears it cleanly when stopped.
2. **Pre-eligibility tick (`999_999 ms`)**: One millisecond before `review:9101`
   is due, both apps record `[1, 0, 0, 0]` (`observed_failures`,
   `accepted_requests`, `alert_conditions`, `unavailable_work`) with no sends
   and no alerts.
3. **Review eligibility (`1_000_000 ms`)**: `review:9101` accepts
   `review-req-1` (`[1, 1, 0, 0]`) while `planner:9101` remains in backoff
   (`[1, 0, 0, 0]`).
4. **Acknowledged without confirmation (`1_199_999 ms`)**: Because
   acknowledgment does not confirm a failure or outcome, `review:9101` is
   counted as unavailable work (`[1, 0, 0, 1]`) with no alert and no duplicate
   send. `planner:9101` remains in backoff one millisecond before eligibility.
5. **Independent planner eligibility (`1_200_000 ms`)**: `planner:9101`
   accepts `planner-req-1` (`[1, 1, 0, 0]`) while `review:9101` stays
   unresolved (`[1, 0, 0, 1]`).
6. **Third-failure alert scoped to one app (`1_500_000 ms`)**: After confirming
   `review-req-1` as a third failure completed at `1_250_000 ms` (next retry
   at `2_450_000 ms`), `review:9101` emits `{ app: 'review', deliveryId: 9101,
failureCount: 3 }` and waits (`[1, 0, 1, 0]`). `planner:9101` reports a
   `200` observation (`[0, 0, 0, 0]`), which neither erases `planner:9101`'s
   own confirmed history and pending claim nor resets `review:9101`'s history.
7. **Post-threshold backoff boundary (`2_449_999 ms` and `2_450_000 ms`)**:
   One millisecond before `2_450_000 ms`, `review:9101` reports the alert
   condition again without dispatching. At `2_450_000 ms`, it accepts
   `review-req-2` (`[1, 1, 1, 0]`) while `planner:9101` continues reporting
   `200` with no alerts or requests.

No REST traffic, external notifications, production code changes, or CI
configuration changes are involved.

## What remains unverified

This offline replay does not establish:

- Live GitHub App REST listing, redelivery request behavior, rate limits, or
  authentication across two deployed apps.
- Real durable database locking, transaction isolation, or crash recovery for
  confirmed histories and unresolved request IDs.
- Production timer scheduling, process restarts, or metric exporter delivery.
- End-to-end alert notification delivery and routing to on-call channels.
