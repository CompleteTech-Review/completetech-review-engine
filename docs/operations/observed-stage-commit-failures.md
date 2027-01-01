# Observed two-stage commit-failure worker test

This note documents the scope and limits of
[observed-stage-commit-failures.test.ts](../../apps/worker/test/observed-stage-commit-failures.test.ts).

## What it exercises

The test runs the real `executeMockStageSequence` and the real outcome
conversion inside `createMockReviewExecutor` using:

- the same `openReviewExecutionStore` mock seam pattern as
  [mock-execution.test.ts](../../apps/worker/test/mock-execution.test.ts), and
- controlled promises for `executeMockStage` and `executeObservedMockStage`
  (no sleeps).

When the first stage succeeds and the second cannot finish, it verifies:

- **Failed second stage**: the outcome returned to the store callback is
  `{ status: 'failed', decision: 'incomplete', result: null, publication: null, observations: [], reason: 'execution_failed' }`
  with no first-stage `result`, `publication`, or `observations`.
- **Cancellation while the second stage runs**: aborting the caller signal
  aborts the signal passed to the second stage; even if the second stage
  resolves afterwards with a completed result, the store callback receives
  `status: 'cancelled'`, `decision: 'incomplete'`, `result: null`,
  `publication: null`, `observations: []`, and `reason: 'execution_cancelled'`.
- **Completion after the shared deadline**: advancing fake system time past
  the configured `timeoutMs` causes the second stage's late completion to
  convert into `status: 'timed_out'`, `decision: 'incomplete'`, `result: null`,
  `publication: null`, `observations: []`, and `reason: 'execution_timed_out'`.
- **Single run identity and store acknowledgement**: `store.run` is called once
  with the single `runId`, `tenantId`, `expectedHeadSha`, and
  `configurationVersion: 'mock-observed-v1'`, and `execute()` does not settle
  until the store resolves.
- **Replay of a committed incomplete receipt**: a second `execute()` against a
  store seam returning the committed incomplete receipt with `replayed: true`
  returns the projected incomplete result without invoking either stage again.
- **Cleanup without sleeps**: when the store rejects while the second stage is
  still running, the executor aborts the stage signal and waits for the
  in-flight stage promise to settle before rethrowing the store error.

## Limits of this worker test

- **No PostgreSQL persistence**: `openReviewExecutionStore` is mocked. Real
  transactions, row locks, triggers, RLS, digest checks, receipt immutability,
  and commit/rollback behavior are not exercised here. Those remain covered by
  `packages/db/test/review-execution-store.test.ts` when run against disposable
  PostgreSQL.
- **No native worker threads**: stage functions are controlled promises rather
  than owned Node `worker_threads`. Thread termination, heap limits, and worker
  message validation remain covered by
  [bounded-mock-stage.test.ts](../../packages/review/test/bounded-mock-stage.test.ts)
  and [mock-stage.test.ts](../../apps/worker/test/mock-stage.test.ts).
- **No Temporal runtime**: workflow history, activity heartbeats, remote
  cancellation delivery, and Temporal replay are not exercised.
- **No execution-mode, schema, or workflow changes**: Temporal, database schema,
  and configured execution modes remain unchanged. See
  [persisted-mock-execution.md](persisted-mock-execution.md) for the operator
  contract and remaining milestone acceptance items.
