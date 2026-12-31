# Retry-after cap conflict

`assessRetryAfterCapConflicts` is an offline static check for a configured
maximum retry delay that can shorten a caller supplied minimum. It reuses
`assessRetryAfterBudgets` to project the required delay as the larger of
normalized backoff and minimum delay, and to honor exhausted attempt limits.
Inputs and delay units are normalized by the caller; only milliseconds are
supported.

## Operation order

Each policy supplies an explicit permutation of `backoff`, `minimum`,
`maximum`, and `cap`. When `cap` comes after `maximum`, it caps the combined
delay. The effective delay is `min(max(backoff, minimum), cap)`, and a conflict
is proven when that result is below the caller minimum. When `cap` comes before
`maximum`, it only caps local backoff. The effective delay is
`max(minimum, min(backoff, cap))`, so that local cap cannot violate the
caller minimum. An invalid, incomplete, duplicated, or ambiguous order returns
`unknown`.

For a proven conflict, output includes the effective shortened delay, the
shortfall below the caller minimum, and the source identities for the policy,
minimum, and cap. If the policy stops when a cap would shorten the combined
wait, output is `stopped` with the would-be shortfall and no effective retry
delay because no retry is scheduled. Equality is safe; a zero cap is handled
as an ordinary non-negative delay. Exhausted attempts are reported before
timing and operation details are needed.

## Arithmetic and limits

Durations are non-negative safe integers in milliseconds. The existing budget
projection checks the additions used for elapsed time, required delay, and
attempt completion; any sum outside `Number.MAX_SAFE_INTEGER` is unknown. The
cap assessment uses `Math.max` and `Math.min` over already validated safe
integers, which do not add or multiply values and therefore cannot overflow.
Inputs are limited to 1000 records.

This check does not parse HTTP headers, sleep, make HTTP calls, or change worker
retry policy. `static_tool` evidence describes only the normalized policy
analysis; callers must bind each source identity to the reviewed snapshot.
