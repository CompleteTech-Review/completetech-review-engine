# Queue retry delay and retention bound

`assessQueueRetryDelayRetention` in `@ctr/evidence` compares caller-normalized retry delays with one queue's configured message retention. The helper is internal and offline; every result is `model_inferred`.

## Input contract

Each policy contains a queue ID and source location, `retentionMs`, the initial enqueue-to-delivery delay, total attempts including initial delivery, and one normalized maximum delay for each retry. The caller supplies each retry delay after applying the configured backoff, jitter bound and cap. There must be exactly `totalAttempts - 1` delays. Durations are non-negative safe integer milliseconds; a policy has at most 1,000 attempts.

The caller must also provide explicit `retentionOrigin`, `expiryAction`, and `retentionReset` semantics. `retentionOrigin` is `enqueue` or `first-delivery`; `expiryAction` must be `prevents-delivery`; and `retentionReset` must be `does-not-reset`. Unknown origin, unsupported expiry action, or unknown/resetting retention behavior is inconclusive. With enqueue origin, initial delivery delay consumes retention. With first-delivery origin, it precedes the retention window and is not counted. Attempt times are the initial delay (for enqueue origin) plus the cumulative intervening retry delays.

An attempt at or beyond retention is reported as the first unreachable attempt, including its elapsed time. Exact expiry is unreachable. A schedule with no retry delay (one total attempt) still checks whether the initial attempt is within the queue's retention window.

## Limits

This is a configuration bound from caller-supplied normalized values. It excludes processing duration and redrive destinations, and does not parse manifests, resolve broker defaults, observe message delivery, or prove runtime loss. The caller must bind the values and source attribution to the reviewed configuration. Arithmetic outside JavaScript's safe integer range is inconclusive.
