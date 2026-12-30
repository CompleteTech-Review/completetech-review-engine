# Stage retry wakeup check

`decideStageRetryWakeup` connects `decideProviderBreakerRetry` to a deterministic
check when a delayed retry becomes due. The caller supplies the recorded retry and
breaker inputs from the original failure, the expected workflow pin, stage, next
attempt and provider scope, the current checkpoint, the current breaker window, the
cancellation flag, and the logical wakeup time (`nowMs`).

Eligibility is always recomputed from `recorded.retry.nowMs` (the original failure
time), never from the wakeup clock. Polling before or after the eligible timestamp
therefore never shifts `nextEligibleAtMs`.

## Checks and precedence

1. Input fields are snapshotted into owned values and validated before evaluation.
   Workflow key, version and stage ID must match across the expected pin, recorded
   retry, recorded checkpoint and current checkpoint. Tenant ID and provider revision
   must match across the expected scope, recorded breaker and current breaker.
2. `unknown_side_effect` from either the recorded or current checkpoint always
   returns `{ kind: 'unknown_side_effect' }` so ambiguous writes require
   reconciliation before another attempt.
3. Non-retry recorded outcomes (`breaker_open`, `exhausted`, `permanent`,
   `cancelled`) are preserved.
4. `permanent` or `cancelled` on the current checkpoint, or `cancelled: true`, stops
   dispatch even before the due time or past the deadline.
5. If `currentCheckpoint.attempts` exceeds the recorded attempt count, the helper
   returns `{ kind: 'already_advanced', expectedAttempt, currentAttempts }` instead
   of dispatching a duplicate attempt. A regression or an `expectedAttempt` mismatch
   is rejected.
6. If `nowMs >= recorded.retry.deadlineMs`, it returns
   `{ kind: 'exhausted', reason: 'deadline' }`.
7. The recorded retry is re-evaluated against `currentBreaker` using explicit caller
   policy. If the breaker opened while waiting, it returns `{ kind: 'breaker_open' }`
   even if the wakeup is early.
8. If `nowMs < nextEligibleAtMs`, it returns `{ kind: 'not_due', nextEligibleAtMs, nextAttempt }`.
9. Otherwise, it returns `{ kind: 'dispatch', pin, providerScope, nextAttempt, nextEligibleAtMs }`
   with fresh `pin` and `providerScope` objects.

## Focused test

```bash
pnpm --filter @ctr/worker exec vitest run test/stage-retry-wakeup.test.ts --maxWorkers=1
```

## Offline boundary and open items

This helper is strictly offline and pure. It does not schedule timers, persist
checkpoints, coordinate concurrent dispatch, call providers, enforce authorization,
or choose retry ceilings or breaker recovery thresholds. Durable checkpoint storage,
atomic compare-and-swap on wakeup, Temporal timer wiring, and owner approval of
retry ceilings, breaker recovery rules and fail-closed checkpoint-resume behavior
remain open.
