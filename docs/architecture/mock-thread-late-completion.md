# Mock thread late-completion deadline enforcement

`packages/review/src/bounded-mock-stage.ts` executes both fixed
(`executeMockStage`) and observed (`executeObservedMockStage`) offline mock
stages inside an owned, credential-free Node worker thread.

Previously, `expired` became `true` only when the stage's `setTimeout` callback
ran. If the main event loop delayed that timer callback, a valid worker message
followed by `worker.terminate()` could resolve after `timeoutMs` had already
elapsed and release a passing result with a dry-run publication.

## Stage deadline contract

The stage now captures a monotonic timestamp (`performance.now()` from
`node:perf_hooks`) at the worker thread boundary right before spawning the
thread. Before releasing a result after `worker.terminate()` resolves, it checks
`expired || !(performance.now() - startedAt < timeoutMs)`:

- Exact expiry (`elapsed === timeoutMs`) and any elapsed time past `timeoutMs`
  return `{ executionStatus: 'timed_out', decision: 'incomplete', evidence: { model: 'ctr-mock/heuristic-v1', reason: 'deadline_exceeded' } }`
  with no `result`, `publication` or `observations`.
- Time spent spawning the thread, running the worker, waiting for message
  delivery and awaiting `worker.terminate()` all count toward the stage budget.
- Using `!(elapsed < timeoutMs)` also fails closed if a clock read is non-finite.
- The existing `setTimeout` wakeup stays in place so idle or hung workers are
  still terminated when the timer fires, even if a controlled clock has not
  crossed `timeoutMs`.
- Cancellation keeps precedence: if `signal.aborted` is true before release, the
  stage resolves `cancelled` (`decision: 'incomplete'`, `reason: 'cancelled'`)
  with no passing publication.
- Rejection of `worker.terminate()` still resolves `failed`
  (`decision: 'incomplete'`, `reason: 'execution_failed'`).
- `settled` guarantees `worker.terminate()`, `clearTimeout(timer)` and abort
  listener removal run at most once per stage execution.

## Distinction from the outer sequence budget

`apps/worker/src/mock-stage.ts` (`executeMockStageSequence`) enforces a separate
outer wall-clock budget (`Date.now() + timeoutMs`) across one or more stages
in sequence. That outer check caps each stage's `timeoutMs` to the remaining
sequence budget (up to 10,000 ms) and rechecks the outer deadline after each
stage returns.

The change in `bounded-mock-stage.ts` enforces each individual stage's own
deadline with a monotonic clock inside the thread boundary, including
termination wait time, without relying on wall-clock time or timely timer
callback delivery. The worker scheduler and provider paths are unchanged.
