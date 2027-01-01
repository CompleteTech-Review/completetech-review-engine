# Variable retry attempt time envelope

`@ctr/evidence` provides `assessRetryVariableAttemptEnvelopes` for an offline
worst-case check when attempts have different caller-declared timeout maxima.
Each input supplies a source reference, total attempt count, one timeout bound
per attempt, one maximum delay between adjacent attempts, and a total deadline.
All durations are milliseconds.

The check adds each attempt timeout and each intervening delay in schedule order.
It reports the one-based first attempt whose completion exceeds the deadline,
and reports the full schedule duration when every addition is safe. The full
duration includes delays between attempts but no delay after the final attempt.
An exact deadline fit is `fits`.

Missing bounds, sparse vectors, or a vector length that does not match the
attempt count produce `unknown`. Unsafe integer arithmetic also produces
`unknown` without a partial duration. Results carry deterministic, versioned
`static_tool` evidence. Uniform timeout schedules agree with
`assessRetryTimeEnvelopes` for status and total duration.

This module consumes explicit bounds only. It does not infer retry policy,
simulate traffic, or change worker scheduling. Callers remain responsible for
binding normalized inputs and source references to the reviewed snapshot.
