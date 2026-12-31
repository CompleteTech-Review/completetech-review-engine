# Retry and wakeup clock limits

`apps/worker/test/retry-wakeup-clock-limits.test.ts` verifies the safe-integer
arithmetic boundary shared by `decideStageRetry` (`apps/worker/src/stage-retry-policy.ts`)
and `decideStageRetryWakeup` (`apps/worker/src/stage-retry-wakeup.ts`).

It uses a small independent `BigInt` oracle inside the test file so eligibility and
deadline comparisons can be evaluated with exact integer addition (`now + delay`)
without IEEE-754 float64 rounding or overflow.

## What the test establishes

- **Translated synthetic timelines:** compares `decideStageRetry` and
  `decideStageRetryWakeup` against the `BigInt` oracle for timelines offset near
  `0`, `1`, and `Number.MAX_SAFE_INTEGER - 10`, covering both `transient` and
  `rate_limited` failures and confirming `nextEligibleAtMs` shifts strictly by the
  translation offset.
- **Boundary delays without overflow:** verifies that `retryDelayMs === deadlineMs - nowMs`
  and delays whose sum with `nowMs` exceeds `Number.MAX_SAFE_INTEGER` (including
  `retryDelayMs = Number.MAX_SAFE_INTEGER`) exhaust with `{ kind: 'exhausted', reason: 'deadline' }`.
- **Polling near the ceiling:** polls at the recorded timestamp, one millisecond
  before eligibility, at exact eligibility, and at the deadline near
  `Number.MAX_SAFE_INTEGER`, confirming polling never shifts `nextEligibleAtMs`.
- **Final allowed attempt:** checks that `attempts = maxAttempts - 1` schedules
  `nextAttempt = maxAttempts` and `attempts = maxAttempts` exhausts with
  `reason: 'attempts'`, including at `Number.MAX_SAFE_INTEGER`.
- **Non-dispatchable checkpoints:** confirms that exhaustion (attempts or deadline),
  cancellation (recorded, wakeup flag, or current checkpoint), `unknown_side_effect`
  (recorded or current checkpoint), and an already-open recorded breaker never return
  `dispatch`, even when the current breaker has recovered while waiting.
- **Rejection contract and pinned identities:** asserts rejection of negative,
  non-finite, fractional, and above-`Number.MAX_SAFE_INTEGER` numeric inputs across
  timestamps, delays, attempt counts, and workflow versions; checks that inputs are
  not mutated, `dispatch` returns fresh equal `pin` and `providerScope` objects, and
  mismatched pins or provider scopes throw.

## Local Vitest command

Run the focused test file with a single worker:

```bash
pnpm --filter @ctr/worker exec vitest run test/retry-wakeup-clock-limits.test.ts --maxWorkers=1
```

## Offline boundary and open items

This test suite exercises pure offline helpers only. It does not add timers,
worker dispatch, durable checkpoint storage, circuit-breaker persistence, or a new
retry policy. Owner approval of retry ceilings, provider circuit-breaker recovery
rules, and fail-closed checkpoint-resume behavior remains open.
