# Mock stage run isolation

`apps/worker/test/mock-stage-run-isolation.test.ts` exercises two overlapping
calls to `executeMockStageSequence` from `apps/worker/src/mock-stage.ts` with
independent deadlines, independent `AbortSignal` instances, controllable stage
promises, and a fake clock at the `@ctr/review` package boundary. It leaves
production code, worker activation, and shared test setup unchanged.

## Scenario design

Each test creates two synthetic review inputs with distinct `tenantId`,
`repository`, `pullRequestNumber`, and `headSha` values (`a...a` for run A and
`b...b` for run B), plus separate `AbortController` instances and wall-clock
timeouts:

- Run A always runs with `observed: true` (`executeMockStage` followed by
  `executeObservedMockStage`).
- Run B runs in two modes:
  - `observed: true` (both runs execute the two-stage sequence).
  - `observed: false` (single-stage fallback: run B calls only
    `executeMockStage`).

Run A is always advanced into its observed stage while run B is still paused in
its fixed stage. Each combination runs with both completion release orders:
`stopped_first` (the stopped run settles late before its sibling completes) and
`sibling_first` (the surviving sibling completes before the stopped run settles
late).

## What the suite proves

1. **Per-run cancellation isolation (observed and fallback sibling).** Aborting
   only run A while it is paused in its observed stage returns `cancelled` /
   `incomplete` (`reason: 'cancelled'`) for run A with no `result`,
   `publication`, or `observations`, even when run A's late promise resolves
   with a completed `blocking` result. Run B's signal remains un-aborted, its
   remaining budget is calculated solely from run B's own deadline, and it
   returns its own `headSha`, evidence, publication, and substantive `blocking`
   decision.
2. **Fixed-stage cancellation stops stage progression.** Aborting only run B
   while it is paused in its fixed stage returns `cancelled` / `incomplete` for
   run B without invoking `executeObservedMockStage` for run B, even when run
   B's fixed stage resolves late with a completed result. Run A completes with
   its own `headSha`, evidence, observations, publication, and `blocking`
   decision.
3. **Per-run deadline isolation (observed and fallback sibling).** Advancing the
   fake clock past run A's deadline while run B's deadline is still in the
   future causes run A's late observed-stage completion to return `timed_out` /
   `incomplete` (`reason: 'deadline_exceeded'`) with no publication. Run B
   receives the exact remaining time from its own deadline and returns its own
   completed `blocking` result.
4. **Fixed-stage deadline stops stage progression.** Advancing the fake clock to
   run B's earlier exact deadline while run A still has budget remaining causes
   run B's late fixed-stage completion to return `timed_out` / `incomplete`
   without launching `executeObservedMockStage` for run B, while run A
   completes cleanly with its own evidence and `blocking` decision.
5. **Release-order independence.** Both `stopped_first` and `sibling_first`
   settlement orders preserve the stopped run's terminal failure without a
   publication and preserve the surviving sibling's valid `blocking` result.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/worker exec vitest run test/mock-stage-run-isolation.test.ts --maxWorkers=1
```

## Limits and open work

- The suite mocks `@ctr/review` (`executeMockStage` and
  `executeObservedMockStage`) with controllable promises and fake timers. It
  does not exercise real worker threads, `bounded-mock-stage.ts` termination
  semantics, Temporal workflows, PostgreSQL persistence, or live providers.
- Real worker-thread observed sequence behavior remains covered by
  `apps/worker/test/mock-sequence-thread-replay.test.ts` and database receipt
  isolation requires disposable PostgreSQL in CI (`CTR_FIXTURE_TESTS=1`).
- Issue #1949 acceptance evidence and M2 Temporal replacement (#794 / #345)
  remain separate tracked work.
