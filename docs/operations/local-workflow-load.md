# Local workflow DAG load exercise

This opt-in local exercise runs multiple independent pinned DAG executions through
`replayWorkflowGraph` (`@ctr/core`) and `dispatchWorkflowNode` (`apps/worker`) using
synthetic handlers. It measures enqueue-to-start waiting separately from execution to
the first completed mock review node (`targeted-review` in
`docs/examples/workflow-fast-v1.json`).

This exercise is synthetic and offline only. It makes no cloud, GitHub, Temporal,
PostgreSQL, S3, or paid model calls. It does not invent a production target and makes
no assertion of production SLO compliance for issue #854 (`CTR-E21-F05-T01`).

## Reproducible local invocation

Build `@ctr/core` if `packages/core/dist` is not already present, then run the
deterministic accounting tests:

```sh
pnpm --filter @ctr/core build
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/local-workflow-load.test.ts
```

By default, the opt-in load test is skipped so CI stays fast and deterministic. Enable
it explicitly with `CTR_LOCAL_WORKFLOW_LOAD=1`:

```sh
CTR_LOCAL_WORKFLOW_LOAD=1 \
CTR_LOAD_RUNS=24 \
CTR_LOAD_CONCURRENCY=6 \
CTR_LOAD_HANDLER_DELAY_MS=5 \
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/local-workflow-load.test.ts
```

### Bounded parameters

| Variable                    | Default | Allowed range | Purpose                                               |
| --------------------------- | ------- | ------------- | ----------------------------------------------------- |
| `CTR_LOCAL_WORKFLOW_LOAD`   | unset   | `1` to enable | Opt-in gate for the wall-clock load exercise          |
| `CTR_LOAD_RUNS`             | `24`    | `1..500`      | Number of independent pinned run ledgers to enqueue   |
| `CTR_LOAD_CONCURRENCY`      | `6`     | `1..64`       | Maximum concurrent in-flight runs in the worker pool  |
| `CTR_LOAD_HANDLER_DELAY_MS` | `5`     | `0..500`      | Synthetic delay on the `targeted-review` mock handler |

Out-of-bounds or non-integer values throw a `RangeError` before any handler runs.

## Reported metrics

The exercise writes one JSON summary line to stdout with `syntheticOnly: true` and
`productionSloCompliance: false`:

- `requestedConcurrency` and `achievedConcurrency` (peak simultaneous in-flight runs).
- `completed`, `failed`, `outstanding` (`runCount - completed - failed`), and final `inFlight`.
- `mockReviewCohortSize`: number of runs whose `targeted-review` node succeeded.
- `waitMs`: `startedAt - enqueuedAt` (queueing time before a worker slot starts the run).
- `executionMs`: `firstCompletedMockReviewAt - startedAt` (mock review cohort only).
- `totalMs`: `firstCompletedMockReviewAt - enqueuedAt` (mock review cohort only).

Each latency summary reports `count`, `min`, `p50`, `p95`, `p99`, and `max` using the
nearest-rank method. An empty cohort yields `null` for every percentile rather than `0`.

## Deterministic accounting tests

Always-on unit tests in `apps/worker/test/local-workflow-load.test.ts` cover:

- Input validation boundaries (`runCount`, `concurrency`) with zero handler side effects.
- Exact `enqueuedAt`, `startedAt`, `firstCompletedMockReviewAt`, and percentile accounting with a controlled clock.
- Bounded in-flight work and live `outstanding` counts with delayed handlers.
- Failed handler accounting, descendant prevention (`finish` in `prevented`), and exclusion of failed runs from mock review latency percentiles.
- Empty mock-review cohort returning `null` percentiles.
- Isolation between simultaneous runs (separate ledgers, separate output copies via V8 `serialize`/`deserialize`, mutation and failure in one run leaving another untouched).
- Cleanup on `AbortSignal` cancellation (remaining queued runs never start, pending timers are cleared, `inFlight === 0`, unstarted runs stay accounted for in `outstanding`).

## Sample observed output

On a shared local Linux Node.js v24 environment (`CTR_LOAD_RUNS=24`,
`CTR_LOAD_CONCURRENCY=6`, `CTR_LOAD_HANDLER_DELAY_MS=5`, `--maxWorkers=1`):

- `achievedConcurrency`: `6`
- `completed`: `24`, `failed`: `0`, `outstanding`: `0`, `inFlight`: `0`
- `elapsedMs`: `39.61`
- `waitMs`: min `0.10`, p50 `19.78`, p95 `32.86`, p99 `33.73`, max `33.73`
- `executionMs`: min `4.97`, p50 `6.20`, p95 `16.88`, p99 `17.11`, max `17.11`
- `totalMs`: min `15.54`, p50 `26.58`, p95 `37.91`, p99 `38.89`, max `38.89`

Numbers will vary with host CPU load and timer jitter. Treat them as local diagnostic
observations, not benchmarks or SLO evidence.

## Observed bottlenecks

- **Single-process event loop and validation/replay overhead:** every node dispatch
  re-validates the workflow document with `WorkflowDocumentSchema.parse` and calls
  `replayWorkflowGraph`, plus the scheduler calls `replayWorkflowGraph` on each step.
- **Output isolation copying:** each dependency passed into a handler is cloned via
  V8 `serialize`/`deserialize` to isolate typed-array bytes and reject shared buffers.
- **Fixed pool queueing:** with `runCount > concurrency`, `waitMs` dominates `totalMs`
  for later runs while earlier runs hold the worker slots.
- **Timer granularity:** synthetic `setTimeout` delays include event-loop scheduling
  jitter, visible in the spread between the `5 ms` configured delay and `17.11 ms` max
  `executionMs`.

## Limits of this measurement

- Exercises only the in-memory `fixture-fast` DAG with synthetic handlers and per-run
  in-memory ledgers; it does not test Temporal scheduling, PostgreSQL persistence/RLS,
  webhook ingress, queue backpressure, S3 evidence storage, GitHub API rate limits,
  or real LLM latency/token cost.
- `firstCompletedMockReviewAt` records completion of the synthetic `targeted-review`
  node, not an authoritative GitHub PR review publication receipt (see
  [runtime-slos.md](runtime-slos.md)).
- Runs in a single Node.js process with one Vitest worker; it cannot measure multi-pod
  scaling, cross-process contention, network latency, or memory pressure at production
  concurrency.
- Meeting issue #854 (`CTR-E21-F05-T01`) and the M6 exit gate still requires
  owner-defined target concurrency, the authoritative first-review receipt contract,
  and live or staging infrastructure load tests.
