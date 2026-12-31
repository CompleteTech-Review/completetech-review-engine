# Cross-stage shared provider breaker test

This test exercises two independent stage retries sharing a single caller-supplied
provider failure window by composing the existing pure helpers:

- `decideStageRetry` (`apps/worker/src/stage-retry-policy.ts`)
- `decideProviderBreakerRetry` (`apps/worker/src/provider-breaker.ts`)
- `decideStageRetryWakeup` (`apps/worker/src/stage-retry-wakeup.ts`)

No runtime behavior is changed.

## Fixtures

All thresholds, scopes, and timestamps are explicit caller-defined fixtures:

| Fixture             | Value                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| Shared scope        | `tenantId: 'tenant-a'`, `providerRevision: 'provider-revision-7'`                                              |
| Control revision    | `tenantId: 'tenant-a'`, `providerRevision: 'provider-revision-8'`                                              |
| Control tenant      | `tenantId: 'tenant-b'`, `providerRevision: 'provider-revision-7'`                                              |
| Threshold           | `3` confirmed unique attempts                                                                                  |
| Max attempts        | `4` (each stage starts at `attempts: 1`)                                                                       |
| Failure timestamp   | `nowMs: 100` (logical epoch ms)                                                                                |
| Deadline            | `deadlineMs: 1000`                                                                                             |
| Stage A pin / delay | `{ workflowKey: 'review', workflowVersion: 1, stageId: 'scan' }`, `retryDelayMs: 50` (eligible at `150`)       |
| Stage B pin / delay | `{ workflowKey: 'review', workflowVersion: 1, stageId: 'summarize' }`, `retryDelayMs: 100` (eligible at `200`) |
| Initial window      | `attempt-1` (seq `1`), `attempt-2` (seq `2`) — below threshold                                                 |
| Opened window       | initial window + `stage-a-attempt-2` (seq `3`) — at threshold                                                  |

## What the test establishes

1. **Cross-stage blocking after a shared failure**: Both stages are scheduled as
   `retry` while the shared window has 2 confirmed failures. At `nowMs: 150`, Stage A
   receives `dispatch` while Stage B is still `not_due`. Once Stage A's confirmed
   failure (`stage-a-attempt-2`, sequence `3`) is added to the shared window, Stage B
   returns `breaker_open` at its exact eligible time (`200`) and after its delay has
   expired (`250`), even though `decideStageRetry` alone would still allow retry.
2. **Duplicated receipts vs distinct attempt IDs**: Repeating identical receipts
   (`attempt-1` seq `1`, `attempt-2` seq `2`) does not cross threshold and still
   allows Stage B to `dispatch`. Adding a distinct third attempt ID opens the
   breaker, and repeating that third receipt keeps it open. Conflicting sequences
   for the same attempt ID are rejected with `Conflicting provider failure evidence`.
3. **Scope isolation controls**: A different provider revision (`provider-revision-8`)
   and a separate tenant (`tenant-b`) each still `dispatch` against their own
   below-threshold windows. Mixing a receipt from `tenant-a` / `provider-revision-7`
   into another scope is rejected with `Invalid provider failure evidence`.
4. **Order-independent serialized checkpoint replay**: Replaying JSON-serialized
   recorded inputs and checkpoints in `[stage-a, stage-b]` and `[stage-b, stage-a]`
   orders produces identical wakeup decisions for both the below-threshold and opened
   windows, and preserves the original `pin` and `attempts` counts on every replay.

## Out of scope

Production retry thresholds, breaker recovery/half-open policy, durable checkpoint
persistence, concurrent dispatch coordination, and Temporal timer wiring remain
outside this test and require separate owner decisions and implementation.

## Focused test

```bash
pnpm --filter @ctr/worker exec vitest run test/retry-shared-breaker-cross-stage.test.ts --maxWorkers=1
```
