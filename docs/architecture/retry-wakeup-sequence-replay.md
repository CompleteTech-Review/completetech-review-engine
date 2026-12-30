# Retry and wakeup sequence replay

`apps/worker/test/retry-wakeup-sequence-replay.test.ts` composes the three existing
offline worker helpers across full multi-step sequences of recorded failures and
wakeups using a logical clock and explicit test fixture limits:

- `decideStageRetry` (`apps/worker/src/stage-retry-policy.ts`)
- `decideProviderBreakerRetry` (`apps/worker/src/provider-breaker.ts`)
- `decideStageRetryWakeup` (`apps/worker/src/stage-retry-wakeup.ts`)

Each recorded failure is persisted alongside its retry input, breaker window, and
checkpoint. Each wakeup feeds its decision into the next checkpoint (or leaves state
unchanged when refused). The harness executes every scenario twice: once
uninterrupted in memory, and once with JSON serialization and deserialization
(`JSON.parse(JSON.stringify(state))`) between every step to simulate worker
restarts. The restarted trace, dispatch count, checkpoint, and terminal outcome must
match the uninterrupted run exactly.

## Fixture limits (not production defaults)

| Field              | Value (base fixture) | Purpose                          |
| ------------------ | -------------------- | -------------------------------- |
| `maxAttempts`      | `4`                  | Bounded attempt ceiling in tests |
| `deadlineMs`       | `500`                | Overall deadline epoch ms        |
| `breakerThreshold` | `3`                  | Confirmed failure count to open  |

Individual tests override these values explicitly (for example, `maxAttempts: 5` and
`deadlineMs: 1000` for breaker opening, or `maxAttempts: 2` and `breakerThreshold: 5`
for attempt exhaustion). None of these values select production limits.

## Covered traces

1. **Early wakeup, duplicate after progress, and rate-limit deadline exhaustion**
   - Attempt 1 fails transiently at `t = 100` (`retryDelayMs: 50`, eligible `t = 150`).
   - Early wakeup at `t = 120` returns `not_due` without shifting `nextEligibleAtMs`.
   - Wakeup at `t = 150` dispatches attempt 2 (`dispatchCount = 2`).
   - Stale duplicate wakeup from attempt 1 at `t = 165` returns `already_advanced`
     with no redispatch (`dispatchCount` remains `2`).
   - Attempt 2 fails as `rate_limited` at `t = 180` (`retryDelayMs: 320`), reaching
     `deadlineMs: 500` (`180 + 320 >= 500`). Both `decideStageRetry` and
     `decideProviderBreakerRetry` return `{ kind: 'exhausted', reason: 'deadline' }`.
   - Wakeup at `t = 500` preserves `{ kind: 'exhausted', reason: 'deadline' }` with
     `dispatchCount = 2`.

2. **Repeated confirmed failures opening the breaker**
   - Three confirmed provider failures (`attempt-1`, `attempt-2`, `attempt-3`) are
     appended in sequence order to the tenant/revision-scoped breaker window.
   - Once the window reaches `breakerThreshold: 3`, `decideStageRetry` still permits
     attempt 4, while `decideProviderBreakerRetry` returns `{ kind: 'breaker_open' }`.
   - Subsequent wakeup preserves `{ kind: 'breaker_open' }` with `dispatchCount = 3`.

3. **Cancellation while sleeping**
   - Attempt 1 fails transiently at `t = 100` (`retryDelayMs: 100`, eligible `t = 200`).
   - Wakeup at `t = 130` returns `not_due`.
   - Wakeup at `t = 160` with `cancelled: true` returns `{ kind: 'cancelled' }`.
   - Wakeup at `t = 200` with `cancelled: true` remains `{ kind: 'cancelled' }` with
     `dispatchCount = 1`.

4. **No redispatch on unknown side effects**
   - Recorded `unknown_side_effect` on attempt 2 produces
     `{ kind: 'unknown_side_effect' }` across retry, breaker, and wakeup checks with
     `dispatchCount = 2`.
   - Observing `unknown_side_effect` on the current checkpoint at wakeup overrides a
     pending transient retry and terminates with `{ kind: 'unknown_side_effect' }` and
     `dispatchCount = 1`.

5. **Attempt ceiling exhaustion**
   - With `maxAttempts: 2` and `breakerThreshold: 5`, failing attempt 2 terminates
     with `{ kind: 'exhausted', reason: 'attempts' }` and `dispatchCount = 2`.

## Focused test

```bash
pnpm --filter @ctr/worker exec vitest run test/retry-wakeup-sequence-replay.test.ts --maxWorkers=1
```

## Boundaries and open items

This test suite runs completely offline with no network calls, timers, database, or
Temporal runtime. No outcome represents review approval or a passing check.

Still open for owner decision and later integration work:

- Production retry ceilings, deadlines, and backoff policy.
- Circuit-breaker recovery / half-open rules and default thresholds.
- Fail-closed checkpoint-resume behavior, durable storage, and atomic
  compare-and-swap on wakeup in the version-pinned interpreter.
- Temporal workflow/timer wiring and live provider chaos tests.
