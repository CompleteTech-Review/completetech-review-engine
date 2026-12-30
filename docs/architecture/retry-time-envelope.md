# Retry time envelope

`@ctr/evidence` can assess a caller-normalized retry schedule without invoking
runtime retry code. `assessRetryTimeEnvelopes` takes a source reference, total
attempt count (including the initial attempt), maximum time per attempt, one
caller-supplied maximum delay for each retry, and the total deadline. All time
values use milliseconds.

For `N` attempts, the worst case is `N × perAttemptMs` plus the sum of the
`N - 1` retry delay maxima. A schedule fits when that sum is at most the
deadline. An exceeded schedule reports the worst-case total, deadline, measured
excess, and normalized source reference. A one-attempt schedule has no retry
delays.

Missing bounds or source evidence, a delay count other than `N - 1`, and unsafe
integer arithmetic produce an `unknown` check. The tool does not infer delay
bounds from retry defaults or backoff configuration. The output is versioned
`static_tool` evidence; it does not claim runtime behavior and does not change
the runtime breaker, error taxonomy, or retry defaults. The caller remains
responsible for binding normalized input and source references to the reviewed
snapshot.
