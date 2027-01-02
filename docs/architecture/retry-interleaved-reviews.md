# Interleaved review retry replay

`packages/review/test/retry-interleaved-reviews.test.ts` exercises the pure
`planReviewRetry` function in `packages/review/src/review-retry-plan.ts` with two
independent run keys sharing the same pull request head SHA (`headSha`).

## Scenario covered

- Each run has an existing remote review ID (`101` and `202`), a prior write key
  derived for initial creation, and a distinct deliberate-edit write key derived
  with `deriveIdempotencyKey` from `@ctr/core` (validated with
  `IdempotencyKeySchema`).
- Outcomes are interleaved across both runs in order: `pending`, `unknown`
  (uncertain), confirmed `absent` before the `Retry-After` deadline, confirmed
  `absent` at the deadline, `accepted`, and `completed` readback fed from the
  accepted receipt. Run A and Run B use distinct `retryAfter` deadlines (`1000`
  and `1200`) so one run can become eligible for dispatch while the sibling is
  still deferred.
- Every action in the interleaved sequence is asserted against a literal trace,
  including `reviewKey`, `writeKey`, `targetReviewId` and returned `receipt`.
- At each transition, the test verifies two isolation failures and then confirms
  the original valid input still yields its expected trace entry:
  1. Substituting the sibling run's observation is rejected with a binding
     mismatch.
  2. Keeping the current run's outer `reviewKey` and `writeKey` while swapping
     only the nested `receipt` for the sibling's receipt is rejected with a
     receipt mismatch.
- Single-field receipt tampering (`reviewKey`, `writeKey`, `reviewId`) is also
  rejected on completed readback.
- When only one run loses authorization (`authorized: false`), confirmed absence
  fails closed both before and at its deadline while the sibling run continues
  through `defer`, `update`, `accepted` and `completed`. Non-dispatch states
  (`pending`, `unknown`, `completed`) remain non-dispatching.

## Scope and offline boundary

This test exercises already-classified synthetic facts only. It introduces no
dispatcher, storage layer, network/API call, or change to publication policy,
and makes no changes to `planReviewRetry`. Live uniqueness, authorization
enforcement, durable receipt storage and Retry-After scheduling remain open for
the integrated publisher work in #402 and #403.
