# Review retry delay binding

`packages/review/src/review-retry-delay-binding.ts` is an internal offline adapter that
bridges an HTTP `Retry-After` delay in seconds to the absolute `retryAfter` timestamp
expected by `planReviewRetry`.

## Behaviour

- `bindRetryAfterDelay` parses a non-negative integer delay in seconds (either a safe
  integer number or a strict ASCII digit string matching `^\d+$`), rejects malformed
  values (negative numbers, floats, signs, whitespace, units, HTTP-dates, `NaN` and
  infinities) and rejects unsafe integer arithmetic when multiplying by `1000` or
  adding to `observedAtMs`.
- An admitted delay is bound to the write identity (`reviewKey`, `writeKey`) and its
  original `observedAtMs`. The returned `RetryDelayBinding` is a detached snapshot
  whose `retryAfterMs` equals `observedAtMs + retryAfterSeconds * 1000`.
- When `existingHold` is supplied for the same `(reviewKey, writeKey)`, a shorter or
  equal candidate deadline returns a detached copy of `existingHold` without
  shortening the hold or shifting its anchor. A later valid deadline extends the hold.
  A mismatched `reviewKey` or `writeKey` throws.
- `planReviewRetryWithDelay` reads the current time once from an injected `clock`
  function and validates it as a non-negative safe integer.
- Only `absent` observations with `independentlyConfirmed: true` and a validated
  `delayBinding` matching the write identity may take the delay path into
  `planReviewRetry`. Tampered bindings (where `retryAfterMs` does not match
  `observedAtMs + retryAfterSeconds * 1000`) are rejected.
- `completed`, `accepted`, `pending` and `unknown` observations pass straight through
  to `planReviewRetry` unchanged.
- Stale heads and revoked authority fail closed via `planReviewRetry` while waiting
  and at expiry.

## Offline limits

This module is internal and not exported from `@ctr/review`. It performs no HTTP
writes, no header parsing from live responses, no persistence, no distributed locking
and no policy decisions. Callers are responsible for obtaining `observedAtMs`,
`clock()`, head SHAs, authorization facts and independent absence confirmation from
authoritative sources. Live GitHub `Retry-After` handling, HTTP-date parsing and
durable cross-worker hold persistence remain open for publisher integration in #402
and #403.
