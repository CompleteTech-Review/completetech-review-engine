# Offline trial cancellation boundary

[trial-cancellation-boundary.test.ts](../../packages/core/test/trial-cancellation-boundary.test.ts)
exercises `calculateTrialCapacityWindow` and `selectEntitlementAt` over the same
synthetic cancellation timeline. Both functions are pure snapshot evaluations driven
by caller-supplied inputs: a verified, complete customer and product trial history
and a trial `EntitlementInterval` whose `effectiveTo` is set to the cancellation
instant.

## Verified offline behavior

- **Immediate loss at cancellation:** one millisecond before `cancelledAt`, the
  trial window is `active` with positive remaining capacity (`planCap - usage`) and
  `selectEntitlementAt` returns the trial interval. At `cancelledAt`, the window
  status becomes `cancelled` with `remaining: 0`, and `selectEntitlementAt` returns
  `undefined`.
- **Replay across reinstall and natural expiry:** replaying the same cancelled
  observation under a different `installationId` and at or after the 14-day natural
  expiry keeps `status: 'cancelled'`, `eligible: false`, `remaining: 0`, `endsAt:
cancelledAt`, and no active trial interval.
- **Customer and product isolation:** a different customer or product with no
  matching record in complete, verified history remains `eligible` (with zero trial
  capacity until established) and selects only its own tenant/key interval.
- **Incomplete or unverified history:** missing, incomplete, or unverified history
  returns `history_unavailable` with `eligible: false` and `remaining: 0` across
  reinstalls and never grants another trial.
- **Paid interval separation:** an independently supplied paid interval starting at
  `cancelledAt` under its own key is selected independently by
  `selectEntitlementAt`, while the cancelled trial window remains `cancelled` with
  zero trial capacity and no active trial interval.

## Boundaries and open work

These tests run strictly offline against synthetic data. They do not verify live
GitHub Marketplace webhook or event delivery, atomic uniqueness or usage
reservations, paid access enforcement at runtime, or 30-day private data deletion
tracking. Those behaviors remain separate work.
