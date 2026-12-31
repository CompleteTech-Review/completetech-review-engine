# Nested retry deadline propagation

`@ctr/evidence` provides `analyzeRetryDeadlinePropagation` for offline, static
analysis of caller-normalized attempts on a nested call path. Each record names
the call path and parent scope, the parent and child deadline origins, the
parent's absolute budget, elapsed time from that origin, and the child's timeout
limit. An optional enforced child cap further reduces the child limit.

When the child origin differs from the parent origin, the child is treated as
starting a fresh timeout. For each attempt the check calculates
`elapsedFromParentMs + min(childLimitMs, enforcedChildCapMs)` and compares that
effective deadline with the parent deadline. It reports the first attempt on a
call path and parent scope whose effective deadline exceeds the parent, with
the overrun in milliseconds. Equality fits. An origin shared with the parent
represents a propagated absolute deadline and is not treated as a reset.

The evidence level is `static_tool`. A `configuration-risk` means the supplied
configuration permits a deadline overrun; it does not establish that an attempt
ran, timed out, or was cancelled. Missing origin, elapsed-time, or limit data
produces `unknown` with `missing-evidence`. Unsafe arithmetic also produces
`unknown`. The checker does not infer propagation, child caps, or defaults, and
does not model cancellation, runtime clocks, scheduling delays, or actual
execution. Callers must bind normalized records to the reviewed source and
scope; the checker only compares the evidence supplied to it.
