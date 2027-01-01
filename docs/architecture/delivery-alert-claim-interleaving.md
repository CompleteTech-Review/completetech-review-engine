# Delivery alert and claim interleaving

When a scheduled delivery sweep evaluates a delivery that has reached the alert
threshold (three or more confirmed failures), there is an asynchronous gap between
the initial eligibility snapshot and the atomic claim that actually reserves a
redrive request.

## Snapshot versus claim timing

During each five-minute tick, `startDeliverySchedule` samples the clock once and
runs `sweepDeliveries` sequentially for `review` and `planner`:

1. **Snapshot read and alert decision** (`sweepDeliveries`): reads the current
   `DeliveryHistory` via `readHistory(app, deliveryId)` outside any lock and calls
   `decideDeliveryRedrive`. If `decision.alert` is true, `alert_conditions` is
   incremented and `await notifyAlert(...)` runs before any claim is attempted.
2. **Interleaving window**: while `notifyAlert` is in flight, authoritative state
   for `(app, deliveryId)` can change. Another worker or completion path may record
   an authoritative `succeeded` attempt or a newly pending unresolved request under
   the delivery lock.
3. **Locked revalidation and claim** (`createClaimAndRedrive`): only after
   `notifyAlert` resolves or rejects does the sweep invoke `claimAndRedrive`. The
   claim acquires the per-`(app, deliveryId)` lock, re-reads authoritative history,
   samples its own clock under the lock, and reruns `decideDeliveryRedrive`. If the
   locked decision is no longer `retry`, it records nothing, invokes no sender, and
   returns `'unavailable'`.
4. **Notification failure isolation**: a rejected `notifyAlert` callback is caught
   and ignored in `sweepDeliveries`. It neither forces a claim nor suppresses one;
   the locked eligibility decision alone determines whether a request is recorded
   and sent.
5. **Per-app identity and exported totals**: deliveries are scoped by both `app` and
   `deliveryId`, so the same numeric delivery ID on `review` and `planner` is
   locked, alerted, claimed, and metered independently. The four exported metrics per
   app reflect the outcome of each phase:
   - `observed_failures`: distinct unsuccessful delivery IDs in the listing snapshot.
   - `alert_conditions`: deliveries whose snapshot met the alert threshold (even if
     the callback fails or the later claim sees newer state).
   - `accepted_requests`: claims that were still `retry`-eligible under the lock,
     recorded an unresolved request, and received a sender acknowledgment.
   - `unavailable_work`: includes claims that returned `'unavailable'` after locked
     revalidation found an authoritative success or a newly pending request, as well
     as deliveries that were already unresolved at snapshot time.

Because `startDeliverySchedule` skips ticks while a run is active, a paused alert
callback delays completion of the current tick and prevents overlapping ticks from
starting until it settles. On the next tick after state changes, `readHistory`
observes the updated history: a recorded success drops `unavailable_work` to zero
and skips claiming (no send), while `alert_conditions` remains `1` because
`decideDeliveryRedrive` sets `alert` whenever confirmed failures are at least
three even after a later success. A pending request continues to report both
`unavailable_work` and `alert_conditions` while confirmed failures remain at or
above three.

## Offline verification scope

`apps/worker/test/delivery-alert-claim-interleaving.test.ts` exercises this
interleaving offline using `startDeliverySchedule`, a controlled clock, the real
`createClaimAndRedrive` adapter, and an in-memory transactional history store with
no external notifications, real waits, or GitHub calls. It verifies authoritative
success during a paused alert, a newly pending request during a paused alert with a
still-eligible control on the other app sharing the same delivery ID, skipped ticks
while paused, notification failure isolation in both eligible and ineligible states,
and the four exported metrics across consecutive ticks.

Production database locking, cross-process durability, real alert delivery, GitHub
REST redelivery, and live schedule activation remain outside this test and doc.
