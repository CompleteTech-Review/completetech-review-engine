# Retry-after date clock fit

`@ctr/evidence` includes an offline companion to
[retry-after-budget](retry-after-budget.md) for absolute retry dates.
`assessRetryAfterDateClockFits` converts already-decoded timestamps and
caller-declared clock-offset bounds into a remaining-wait interval at receipt,
then applies `assessRetryAfterBudgets` at both endpoints.

## Sign convention

Clock offsets use `server-minus-local-ms`:

```text
clockOffsetMs = serverTimeMs - localTimeMs
```

- A **positive** offset means the server clock is ahead of the local clock.
- A **negative** offset means the server clock is behind the local clock.
- At local receipt time `localReceiptMs`, the server clock is assumed to lie in
  the inclusive interval
  `[localReceiptMs + minClockOffsetMs, localReceiptMs + maxClockOffsetMs]`.

Therefore, the remaining wait until `retryDateMs` at receipt (clamped at zero
for elapsed dates) is:

```text
minWaitMs = max(0, retryDateMs - (localReceiptMs + maxClockOffsetMs))
maxWaitMs = max(0, retryDateMs - (localReceiptMs + minClockOffsetMs))
```

A larger (more positive) offset shrinks the remaining wait; a smaller (more
negative) offset increases it.

## Supported inputs

Each record provides the fields required by `assessRetryAfterBudgets` (except
`minRetryDelayMs`, which is derived from the date interval) plus:

- `serverDateMs`: already-decoded server date timestamp in epoch milliseconds.
- `retryDateMs`: already-decoded absolute retry date timestamp in epoch
  milliseconds.
- `localReceiptMs`: local receipt timestamp in epoch milliseconds.
- `minClockOffsetMs`: inclusive lower bound on `serverTimeMs - localTimeMs`
  (signed safe integer).
- `maxClockOffsetMs`: inclusive upper bound on `serverTimeMs - localTimeMs`
  (signed safe integer, with `minClockOffsetMs <= maxClockOffsetMs`).

All timestamps and offset bounds must be safe integers.

## Evaluation rules

1. Malformed batch inputs (non-array, more than 1000 records, non-object
   entries, or invalid source metadata) throw `invalid normalized input`.
2. Missing or invalid `source`, `attemptsUsed`, or `totalAttempts` returns
   `status: 'unknown'` with `reason: 'missing-evidence'`.
3. When `attemptsUsed >= totalAttempts`, the check delegates to
   `assessRetryAfterBudgets` and returns `status: 'exhausted'` with
   `reason: 'attempts-exhausted'`, even when date or timing fields are omitted.
4. Missing or non-safe-integer date, receipt, or clock-offset fields return
   `status: 'unknown'` with `reason: 'missing-evidence'`.
5. Reversed bounds (`minClockOffsetMs > maxClockOffsetMs`) return
   `status: 'unknown'` with `reason: 'invalid-clock-offset-bounds'`.
6. Any intermediate sum or difference that leaves JavaScript safe-integer range
   (including inside `assessRetryAfterBudgets`) returns `status: 'unknown'` with
   `reason: 'unsafe-arithmetic'`.
7. `assessRetryAfterBudgets` is evaluated at `minRetryDelayMs = minWaitMs` and
   `minRetryDelayMs = maxWaitMs`:
   - Both `'fits'` -> `status: 'fits'` (definite fit, including exact deadline
     equality at the upper bound).
   - Both `'exceeds'` -> `status: 'exceeds'` with `reason: 'deadline-exceeded'`
     (definite excess).
   - Lower bound `'fits'`, upper bound `'exceeds'` -> `status: 'uncertain'`
     with `reason: 'clock-uncertainty-crosses-deadline'`.
   - Either endpoint `'unknown'` -> `status: 'unknown'` propagating
     `'unsafe-arithmetic'` or `'missing-evidence'`.

`serverDeclaredWaitMs` records `max(0, retryDateMs - serverDateMs)` for
transparency without assuming zero network transit delay.

## Evidence and assumptions

- Output is versioned `static_tool` evidence and does not claim HTTP parsing,
  runtime retry behavior, sandbox execution, tests, drills, or load tests ran.
- The module performs no HTTP header/date parsing, real-clock reads, or network
  calls.
- It does not change actual retry scheduling, package exports, or publication.
- Callers are responsible for decoding timestamps, declaring defensible clock
  offset bounds, and binding inputs and source references to the reviewed
  snapshot.
