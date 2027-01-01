# Delivery tick clock recovery

`apps/worker/test/delivery-tick-clock-recovery.test.ts` replays the real
five-minute delivery schedule across a nonmonotonic injected clock. Existing
backoff tests check individual due times; this replay exercises a continuous
series of scheduled ticks using fake timers, `startDeliverySchedule`,
`sweepDeliveries`, `decideDeliveryRedrive`, `createClaimAndRedrive`, and
`resolveDeliveryAttempt` over local in-memory ports.

Review and Planner both expose delivery `8401` with separate histories. The
series verifies:

1. **Tick 1 (`1,000,000 ms`)**: Review has two confirmed failures ending at
   `400,000 ms` (capped delay `600,000 ms`), so its request is accepted. Planner
   has an unresolved request for the same delivery number and is counted as
   unavailable without dispatch.
2. **Confirmed failure and Tick 2 (`1,300,000 ms`)**: Review's accepted request
   is resolved as a third confirmed failure completed at `1,200,000 ms`. The
   alert condition is counted and notified, while retry waits until
   `1,800,000 ms`.
3. **Clock rollback on Tick 3 (`1,100,000 ms`)**: With the clock rolled back
   before `1,200,000 ms`, Review's future completion evidence fails closed as
   unavailable work and emits neither a request nor an alert. Planner's shared
   delivery `8401` remains suppressed as unresolved, while an unrelated eligible
   Planner delivery (`8402`) is accepted and progresses normally.
4. **Partial catch-up on Tick 4 (`1,799,999 ms`)**: One millisecond before the
   next due time, Review reports the alert condition again without retrying.
   Both Planner deliveries carry unresolved requests and remain suppressed.
5. **Due time catch-up on Tick 5 (`1,800,000 ms`)**: Review accepts the next
   request at the exact capped backoff boundary. Stopping the schedule clears
   the interval so later timer advances produce no additional metrics or sends.

A second focused check confirms that calling `createClaimAndRedrive` directly
while the injected clock is behind a confirmed completion returns `unavailable`
without recording an unresolved request or sending a redelivery.

This is an offline replay. It does not change scheduling or retry policy, uses
no live timers or GitHub transport, and does not prove production database
durability, cross-process locking, or live metric exporter behavior.
