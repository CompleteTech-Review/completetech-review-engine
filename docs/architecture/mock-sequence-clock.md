# Mock sequence clock enforcement

`executeMockStageSequence` in `apps/worker/src/mock-stage.ts` previously
computed its remaining budget solely from `wallDeadline - Date.now()`. If the
system wall clock jumped backward during the first stage, the observed second
stage could receive more than the shared timeout budget, and a late completion
could slip past the final deadline check.

The sequence now tracks both a wall-clock deadline (`Date.now() + timeoutMs`)
and a monotonic deadline (`performance.now() + timeoutMs`). Before launching
each stage and after the final stage settles, it computes:

```ts
Math.floor(Math.min(wallDeadline - Date.now(), monotonicDeadline - performance.now()));
```

- A backward wall-clock jump cannot extend the remaining allowance beyond the
  monotonic budget.
- A forward wall-clock jump still respects the existing wall-clock cutoff.
- Fractional milliseconds are floored to whole milliseconds before checking the
  `< 1` exhaustion threshold and passing the budget to the stage.
- Cancellation is checked before timeout so `signal.aborted` keeps precedence.
- The 10-second per-stage ceiling, single-stage default (`observed = false`),
  first-stage failure short-circuit, and blocking final decisions are preserved.
- Persisted execution and Temporal contracts are unchanged; the change is
  internal to `apps/worker/src/mock-stage.ts`.

`apps/worker/test/mock-sequence-clock.test.ts` verifies these cases using
independently controlled `Date.now` and `performance.now` clocks.
