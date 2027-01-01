# Retry wakeup provider revision isolation replay

This note describes the offline Vitest replay in
`apps/worker/test/retry-provider-revision-isolation.test.ts`. It composes the
existing pure helpers with no production code or CI changes:

- `decideStageRetry` (`apps/worker/src/stage-retry-policy.ts`)
- `decideProviderBreakerRetry` (`apps/worker/src/provider-breaker.ts`)
- `decideStageRetryWakeup` (`apps/worker/src/stage-retry-wakeup.ts`)

## Synthetic fixtures

All timestamps are injected logical epoch milliseconds. No real timers, queues,
databases, or provider calls are used.

| Fixture          | Value                                                                      |
| ---------------- | -------------------------------------------------------------------------- |
| Revision A scope | `tenantId: 'tenant-1'`, `providerRevision: 'provider-rev-a'`               |
| Revision B scope | `tenantId: 'tenant-1'`, `providerRevision: 'provider-rev-b'`               |
| Tenant 2 scope   | `tenantId: 'tenant-2'`, `providerRevision: 'provider-rev-a'`               |
| Stage pin (v1)   | `{ workflowKey: 'review', workflowVersion: 1, stageId: 'analyze' }`        |
| Stage pin (v2)   | `{ workflowKey: 'review', workflowVersion: 2, stageId: 'analyze' }`        |
| Threshold        | `3` unique confirmed failure attempts                                      |
| Max attempts     | `3` (recorded at `attempts: 1`, expected next attempt `2`)                 |
| Recorded time    | `nowMs: 1000`                                                              |
| Retry delay      | `retryDelayMs: 500` (`nextEligibleAtMs: 1500`)                             |
| Deadline         | `deadlineMs: 5000`                                                         |
| Initial window   | `2` unique confirmed failures (below threshold)                            |
| Opened window    | Initial window plus a `3`rd unique confirmed failure (at threshold, opens) |

## What the local replay establishes

1. **Same-tenant provider revision isolation**: A delayed retry recorded against
   `provider-rev-a` is serialized with JSON round-tripping and replayed while
   `provider-rev-b` for the same tenant, stage ID, logical clock, and attempt
   number has an open breaker. Delivering the saved revision A wakeup against
   revision B's scope or breaker throws `Stage retry wakeup provider scope mismatch`.
   Mixing a confirmed failure from revision B into revision A's breaker window
   throws `Invalid provider failure evidence`. Revision A remains `not_due` at
   `1499` and returns `dispatch` at `1500` under its own history. Once a third
   confirmed failure is added to revision A's own window, `decideStageRetry`
   still returns `retry`, while both `decideProviderBreakerRetry` and
   `decideStageRetryWakeup` return `breaker_open` at `1500` and `1600`.
2. **Cross-tenant isolation on the same revision**: Repeating the flow with
   `tenant-2` using `provider-rev-a` while `tenant-1` on `provider-rev-a` is
   open rejects cross-tenant scope/breaker delivery (`Stage retry wakeup provider scope mismatch`)
   and mixed failure windows (`Invalid provider failure evidence`), lets
   `tenant-2` dispatch under its own below-threshold history, and returns
   `breaker_open` once `tenant-2` records a third failure.
3. **Workflow version mismatch and advanced checkpoints**: Changing either the
   caller `pin` or `currentCheckpoint.pin` from `workflowVersion: 1` to
   `workflowVersion: 2` throws `Stage retry wakeup pin mismatch`, while a retry
   recorded and delivered consistently at version `2` returns `dispatch`. An
   already advanced checkpoint (`currentCheckpoint.attempts: 2`) returns
   `already_advanced` with `expectedAttempt: 2` and `currentAttempts: 2` under
   both closed and opened breakers. A mismatched `expectedAttempt: 3` against
   an unadvanced checkpoint throws `Stage retry wakeup expected attempt mismatch`.

## Unverified live behavior

This offline replay does not verify:

- Durable persistence, serialization schemas, or atomic compare-and-swap updates
  for checkpoints and wakeup records in Postgres.
- Temporal timer scheduling, workflow replay determinism, worker restarts, or
  concurrent wakeup delivery across multiple workers.
- Live provider failure classification, real rate-limit backoff headers, or
  breaker half-open/recovery transitions.
- Owner approval for production retry ceilings, circuit-breaker recovery rules,
  and fail-closed checkpoint-resume behavior (tracked in `#459`).

## Focused test

```bash
pnpm --filter @ctr/worker exec vitest run test/retry-provider-revision-isolation.test.ts --maxWorkers=1
```
