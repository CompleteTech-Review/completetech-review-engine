# Retry backoff jitter envelope

`@ctr/evidence` can compare explicit retry delay intervals with a caller deadline
without invoking runtime retry code. `assessRetryBackoffJitterEnvelopes` accepts a
source reference, total attempt count including the initial attempt, a maximum
duration for each attempt, one inclusive minimum and maximum delay for every
retry, and the total deadline. Time values are non-negative safe integer
milliseconds. The caller supplies already normalized values and binds them and
their source coordinates to the reviewed snapshot.

The validator sums each attempt duration and the corresponding retry delay
bounds using checked integer arithmetic. `all-fit` means the longest schedule is
at or before the deadline; `some-fit` means the shortest schedule is at or before
the deadline and the longest is after it; `none-fit` means even the shortest
schedule is after it. Equality fits. `earliestAffectedAttempt` is the one-based
attempt at whose completion the longest schedule first passes the deadline, or
`null` when all schedules fit. Attempt duration is counted consistently in both
envelopes, including the final attempt.

Every retry requires an explicit interval with both bounds, and the minimum may
not exceed the maximum. Missing evidence, a delay count other than attempts minus
one, malformed intervals, or unsafe totals produce `unknown`. Input is bounded
to 1000 policies and 1000 delays per policy. The validator does not sample
jitter, infer intervals from retry defaults or caps, model probability, or
establish runtime behavior. Results are versioned `static_tool` evidence and do
not change retry behavior or defaults.
