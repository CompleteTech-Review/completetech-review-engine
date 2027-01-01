# Delivery truncation recovery ticks

`apps/worker/test/delivery-truncation-recovery-ticks.test.ts` exercises
`startDeliverySchedule` across changing listing coverage using the real
observation (`observeDeliveriesWithCompleteness`) and redrive policy
(`decideDeliveryRedrive`) paths over a fake five-minute clock,
`InMemoryDeliveryStatusFixture`, and explicit per-`(app, deliveryId)` attempt
histories.

Review and Planner share numeric delivery IDs `9101` and `9102` with distinct
outcomes:

- **Review**: `9101` is observed as HTTP `500` on every tick (2 confirmed
  failures ending at `1,200,000 ms`, capped backoff `600,000 ms`, due at
  `1,800,000 ms`). `9102` is omitted from the truncated Tick 1 listing and
  returned as HTTP `502` on Ticks 2 and 3 (2 confirmed failures ending at
  `1,300,000 ms`, capped backoff `600,000 ms`, due at `1,900,000 ms`).
- **Planner**: `9101` is HTTP `200` on every tick, and `9102` is HTTP `503` on
  every tick (3 confirmed failures ending at `700,000 ms`, capped backoff
  `600,000 ms`, due at `1,300,000 ms`).

## Tick evidence

1. **Tick 1 (`1,300,000 ms`)**: Review returns a truncated listing containing
   only `9101`. `9102` is not written to the status sink and its history is not
   read or modified. Review records `observed_failures: 1`,
   `accepted_requests: 0`, `alert_conditions: 0`, and `unavailable_work: 1`.
   Planner returns a complete listing with both IDs; `9101` (`200`) is recorded
   without a history read, and `9102` (`503`) emits an alert and accepted claim
   at exact backoff expiry (`observed_failures: 1`, `accepted_requests: 1`,
   `alert_conditions: 1`, `unavailable_work: 0`).
2. **Tick 2 (`1,600,000 ms`)**: Review returns a complete listing with both
   `9101` and the previously omitted `9102`. Both are recorded in the status
   sink and read from history; neither is eligible yet, and `9102` is confirmed
   to be `wait` (never treated as a succeeded attempt). Review records
   `observed_failures: 2` and zeros for the remaining three metrics. Planner's
   `9102` carries the unresolved request from Tick 1, so it continues to emit
   the alert condition while reporting `unavailable_work: 1` and zero accepted
   requests.
3. **Tick 3 (`1,900,000 ms`)**: Review observes `9101` for a third time with
   only two confirmed failures, proving repeated observations alone cannot cross
   the three-failure alert threshold (`alert_conditions: 0`, no review alerts).
   Review `9102` becomes eligible exactly at backoff expiry (`retryAt:
1,900,000 ms`). Both review deliveries are claimed (`accepted_requests: 2`).
   Planner `9102` remains unresolved with `alert_conditions: 1` and
   `unavailable_work: 1`.

After calling the returned `stop` function, advancing the fake clock by another
five minutes produces no status writes, history reads, claims, alerts, or
metrics.

## Scope

This is an offline test and evidence record. It does not activate a delivery
schedule, contact GitHub, change production policy or storage, or establish
live metric export or cross-process locking.
