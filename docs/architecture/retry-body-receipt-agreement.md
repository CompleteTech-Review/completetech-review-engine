# Retry body receipt agreement

`packages/review/src/retry-body-receipt-agreement.ts` is an internal offline check
for callers that retain an expected opaque body digest alongside a recorded review
intent.

## Behaviour

- `planReviewRetryWithExpectedBody` wraps `planReviewRetryWithDelay` without
  changing the existing planner signatures, write keys, delay rules, or `COMMENT`
  policy.
- The caller supplies `expectedBodyDigest` independently of the observation. It
  must be a non-blank string (`typeof value === 'string' && value.trim().length > 0`);
  missing, non-string, empty, or whitespace-only values throw
  `Invalid expected review body digest`, even for non-receipt observations.
- `expectedBodyDigest` and `update` are captured once from the input object before
  delegating to `planReviewRetryWithDelay`.
- When `planReviewRetryWithDelay` returns `return-receipt` (from either an
  `accepted` or a `completed` observation), the wrapper checks
  `plan.receipt.bodyDigest === expectedBodyDigest` using exact opaque string
  equality with no trimming, case folding, prefix handling, or Unicode
  normalization. A mismatch throws `Mismatched review body digest in receipt`
  before exposing completion.
- Planner decisions for `pending`, `unknown`, and independently confirmed `absent`
  observations (`reconcile`, `defer`, `retry`, and `update`) are preserved unchanged.
- Errors thrown by `planReviewRetryWithDelay` (invalid clock, mismatched write
  binding, unconfirmed absence, tampered delay binding, stale head, or denied
  authority) propagate unchanged.

## Offline limits

This module is internal and not exported from `@ctr/review`. It defines no hashing
scheme, performs no storage or persistence, dispatches no HTTP requests, and makes
no policy decisions. Callers remain responsible for computing, retaining, and
supplying the authoritative `expectedBodyDigest` for the intended review body, as
well as obtaining observations, clock readings, head SHAs, and authorization facts.
Live integration into the review publisher remains open under #402.
