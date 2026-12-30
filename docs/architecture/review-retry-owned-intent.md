# Review retry owned observation

`planReviewRetry` in `packages/review/src/review-retry-plan.ts` captures every required
input, update target, observation binding, reconciliation field and receipt field once
before validating those captured values and returning a decision. This prevents a
changing property or getter from passing validation under one value and driving the
decision or returned payload under another.

Completed and accepted writes both return a newly constructed receipt object from the
captured values rather than returning the caller's completed receipt by reference.
Mutating the returned receipt after planning does not mutate the original receipt or
subsequent replays. Existing key checks, stale-head and authorization errors, the
`Retry-After` boundary (`now < retryAfter` defers; `now === retryAfter` may dispatch),
and the distinction between retries and deliberate updates remain unchanged.

## Offline boundary

This remains a pure, offline decision step with no I/O, transport, persistence or
reconciliation calls. Caller-supplied observations, receipts, head SHAs, timestamps
and authorization flags are trusted only to the extent the integrated publisher obtains
them from durable storage, authoritative GitHub reconciliation and current permission
checks. Live uniqueness, concurrency control and Retry-After enforcement remain open
for the publisher integration in #402 and #403.
