# Retry-after budget

`@ctr/evidence` can assess whether one more retry attempt fits within a
request deadline after honoring both configured backoff and a caller-declared
minimum retry delay. `assessRetryAfterBudgets` is an internal offline check
over caller-normalized millisecond records following the same conventions as
[retry-time-envelope](retry-time-envelope.md).

## Supported inputs

Each record provides:

- `source`: normalized `{ repository, revision, path, line }` reference.
- `attemptsUsed`: non-negative safe integer count of attempts already made.
- `totalAttempts`: positive safe integer attempt limit including the initial
  attempt.
- `elapsedMs`: elapsed time since request start, in milliseconds.
- `backoffDelayMs`: normalized backoff delay before the next attempt, in
  milliseconds.
- `minRetryDelayMs`: caller-declared minimum retry delay (for example from a
  server), in milliseconds.
- `perAttemptMs`: maximum allowed duration for the next attempt, in
  milliseconds.
- `deadlineMs`: total request deadline measured from request start, in
  milliseconds.

All durations and counts must be safe integers.

## Evaluation rules

1. If `source`, `attemptsUsed`, or `totalAttempts` is missing or invalid, the
   check returns `status: 'unknown'` with `reason: 'missing-evidence'`.
2. If `attemptsUsed >= totalAttempts`, the check returns `status: 'exhausted'`
   with `limitingSource: 'attempt-limit'` and `reason: 'attempts-exhausted'`.
   This takes precedence even when timing fields are omitted.
3. If any timing duration is missing or invalid, the check returns
   `status: 'unknown'` with `reason: 'missing-evidence'`.
4. The required delay before the next attempt is
   `max(backoffDelayMs, minRetryDelayMs)`, with `delaySource` set to
   `'min-retry-delay'`, `'backoff'`, or `'tied'`.
5. `nextAttemptStartMs = elapsedMs + requiredDelayMs` and
   `projectedCompletionMs = nextAttemptStartMs + perAttemptMs`. If either sum
   exceeds `Number.MAX_SAFE_INTEGER`, the check returns `status: 'unknown'` with
   `reason: 'unsafe-arithmetic'`.
6. If `projectedCompletionMs > deadlineMs`, the check returns
   `status: 'exceeds'` with `limitingSource: 'deadline'`,
   `reason: 'deadline-exceeded'`, `remainingBudgetMs: 0`, and
   `excessMs = projectedCompletionMs - deadlineMs`.
7. Otherwise, the check returns `status: 'fits'` with
   `remainingBudgetMs = deadlineMs - projectedCompletionMs`, `excessMs: 0`, and
   `limitingSource` indicating which delay term governed the required delay
   (`'backoff'`, `'min-retry-delay'`, or `'backoff-and-min-delay'`). An exact
   fit reports `remainingBudgetMs: 0`.

Malformed batch inputs (non-array, more than 1000 records, non-object entries,
or invalid source metadata) throw `invalid normalized input`.

## Limits

- This module accepts only normalized durations. It does not parse network
  headers such as `Retry-After` or HTTP dates.
- Output is versioned `static_tool` evidence and does not claim runtime retry
  behavior, sandbox execution, tests, drills, or load tests ran.
- It does not change actual retry scheduling, package exports, or publication.
- Callers remain responsible for binding normalized inputs and source references
  to the reviewed snapshot.
