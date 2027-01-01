# Retry delay observation ownership

`planReviewRetryWithDelay` in `packages/review/src/review-retry-delay-binding.ts`
previously invoked the injected `clock` callback before reading nested observation
and update fields. A clock callback that mutated or reused the caller's objects could
therefore switch an observation from `pending` or `unknown` to `absent`, shorten a
bound `Retry-After` delay, replace or mutate a completed receipt, or retarget a
deliberate update between validation and planning.

## Behaviour

- Top-level input fields, the selected observation (`kind`, binding keys,
  `independentlyConfirmed`, and nested `delayBinding`, `receipt`, or `accepted`
  fields), and any `update` target (`targetReviewId`, `previousWriteKey`) are
  captured into detached values before `clock()` is invoked.
- The `absent` delay path validates write identity, independent absence confirmation,
  and the bound `Retry-After` deadline before reading `clock()`, so rejected delay
  requests fail closed without sampling the clock.
- Valid requests invoke `clock()` once, validate the returned timestamp as a
  non-negative safe integer, and forward the already-captured intent to
  `planReviewRetry`.
- Returned receipts for `completed` and `accepted` observations remain detached
  copies from the captured values.
- Existing key checks, target binding, absolute hold enforcement, and non-dispatch
  branches are preserved unchanged.

## Offline limits

This adapter remains pure and offline: it performs no transport calls, storage reads
or writes, live authority checks, or retry scheduling. Authoritative GitHub
reconciliation, durable hold persistence, and live Retry-After enforcement remain open
for publisher integration in #402 and #403.
