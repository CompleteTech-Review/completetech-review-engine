# Retry backoff sleep budget comparison

`compareRetryBackoffSleepBudgets` compares complete, caller-normalized policy
snapshots from two revisions. A policy has a stable ID, source coordinates,
retained operation IDs, error class IDs, an explicit cumulative sleep allowance,
and one inclusive minimum and maximum wait bound for each retry. All durations
are nonnegative safe integer milliseconds. Delay sequences contain retries only;
their first item is the wait after the first execution, preserving the retry
validator convention that the initial execution is not a retry. No execution
duration or overall request deadline participates in this calculation.

The helper sums the minimum and maximum bounds cumulatively. `earliestMayExhaustAttempt`
is the first one-based execution attempt whose preceding cumulative wait can be
strictly greater than the allowance; `earliestMustExhaustAttempt` is the first
attempt whose minimum cumulative wait is strictly greater. The associated wait
field is the cumulative bound that witnesses the crossing. Equality is within
budget. A policy with no retries has no crossing, including with a zero allowance.
Caller-supplied capped bounds are used as-is; the helper does not infer caps or
defaults. Comparisons retain before and after operation and error class lists
alongside both wait witnesses.

Missing allowance, source, or bounds is inconclusive. Bounds must be present,
ordered and complete, and cumulative additions must remain safe integers. The
helper rejects malformed records, duplicate policy/operation/error identities,
cross-revision source coordinates and inventories above 1,000 records. The
caller must establish inventory completeness and bind normalized values and
sources to the reviewed snapshots. Results are `static_tool` evidence only:
they do not establish runtime scheduling, actual jitter, execution time, request
deadline compliance, or observed exhaustion, and they never supply a default
allowance.
