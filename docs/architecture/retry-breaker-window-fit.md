# Retry breaker window fit

`assessRetryBreakerWindowFit` compares caller-normalized attempt offsets with
declared breaker scopes and open intervals. Inputs use nonnegative integer
milliseconds from one caller-selected timeline origin. Each retry is identified
as an initial attempt or retry; windows use an opening offset and the first
offset at which the breaker is no longer known open. Overlapping windows in one
scope are merged, while different scopes remain independent.

The result identifies retries scheduled in the half-open interval
`[openedAtMs, reopenedAtMs)` and the first later attempt at or after reopening.
An unclassified or explicitly half-open later attempt is reported as uncertain;
only an explicitly eligible attempt is reported eligible. Missing attempt
offsets are listed as missing timing observations. Re-run the check with updated
explicit offsets when the declared delay schedule changes.

This bounded offline check is `static_tool` evidence. The caller must bind the
timeline and breaker observations to its reviewed snapshot. It does not simulate
provider behavior, infer unobserved timings, or predict whether a call succeeds.
The evidence ceiling remains `static_tool`; runtime wiring and policy defaults
are outside this helper.
