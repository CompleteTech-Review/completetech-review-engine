# Stage retry claim replay boundary

[stage-retry-claim-replay.test.ts](../../apps/worker/test/stage-retry-claim-replay.test.ts)
exercises the concurrency boundary around `decideStageRetryWakeup` using a
test-only, in-memory shared checkpoint fixture.

`decideStageRetryWakeup` itself is a pure function with no locks, persistence,
or scheduling. If two consumers read the same due checkpoint concurrently and
each calls `decideStageRetryWakeup`, both will observe `{ kind: 'dispatch' }`.
Preventing duplicate dispatch therefore requires an atomic compare-and-claim
step backed by fresh state.

## Covered scenarios

- **Dual consumers with varied winner**: Two independently scheduled async
  consumers both observe `{ kind: 'dispatch', nextAttempt: 2, nextEligibleAtMs: 150 }`
  behind a synchronization barrier before either attempts to claim. Both winner
  orders (`consumer-a` first and `consumer-b` first) are tested. Exactly one
  simulated dispatch is recorded, the loser receives `already_advanced`, and
  reloading the advanced checkpoint suppresses any duplicate claim.
- **Fresh-fact changes between observation and claim**: After an initial
  `dispatch` observation, each of the following changes is applied before the
  claim runs and re-evaluated against fresh facts:
  - cancellation (`cancelled: true`) -> `{ kind: 'cancelled' }`
  - breaker opening (new confirmed failure reaching `threshold`) -> `{ kind: 'breaker_open' }`
  - exhausted deadline (`nowMs >= deadlineMs`) -> `{ kind: 'exhausted', reason: 'deadline' }`
  - unknown side effect (`currentCheckpoint.failure.kind === 'unknown_side_effect'`) -> `{ kind: 'unknown_side_effect' }`

  In every case the claim is refused, `currentCheckpoint.attempts` stays `1`,
  and no simulated dispatch is recorded.

- **Independent runs sharing a stage name**: Two runs (`run-1` and `run-2`)
  with the same `workflowKey`, `workflowVersion`, and `stageId` advance
  independently without suppressing each other's claim.
- **Repeated early wakeups**: Polling at `nowMs = 100, 115, 130, 149` repeatedly
  returns `{ kind: 'not_due', nextEligibleAtMs: 150, nextAttempt: 2 }` with zero
  claims and no shift in `nextEligibleAtMs`, then succeeds once at `nowMs = 150`.

## Which guarantees depend on the fixture

| Guarantee                                                                                                       | Provided by                           |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Pure, deterministic retry eligibility recomputed from `recorded.retry.nowMs`                                    | `decideStageRetryWakeup`              |
| Pin, provider scope, and expected-attempt validation                                                            | `decideStageRetryWakeup`              |
| Precedence of `unknown_side_effect`, `cancelled`, `already_advanced`, `exhausted`, and `breaker_open`           | `decideStageRetryWakeup`              |
| Atomic compare-and-claim serialization (at most one winner per due retry)                                       | `SharedCheckpointFixture` (test-only) |
| Re-reading fresh checkpoint, breaker, and cancellation state inside the claim                                   | `SharedCheckpointFixture` (test-only) |
| Isolation of independent runs sharing a stage name via composite keys (`runId`, tenant, provider revision, pin) | `SharedCheckpointFixture` (test-only) |
| Snapshot cloning so consumers cannot mutate shared checkpoint state directly                                    | `SharedCheckpointFixture` (test-only) |
| Recording simulated dispatches in memory                                                                        | `SharedCheckpointFixture` (test-only) |

## Focused test

```bash
pnpm --filter @ctr/worker exec vitest run test/stage-retry-claim-replay.test.ts --maxWorkers=1
```

## Offline boundary and open items

This test and fixture perform no provider calls, do not introduce a durable
scheduler, and add no new retry defaults or recovery policy. Production
persistence, distributed atomic compare-and-claim, Temporal timer wiring, and
owner decisions on retry ceilings, breaker recovery rules, and fail-closed
checkpoint-resume behavior remain open under `#459`.
