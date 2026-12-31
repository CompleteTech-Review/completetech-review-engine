# Cancelled fan-out wave parity

`cancelled-fanout-parity.test.ts` extends the offline scenario in
`multi-specialist-dispatch-parity.test.ts` with four independent scanner
specialists pinned to distinct manifest revisions behind a `parallel_branch`
with `maxConcurrency: 2`.

## What is exercised

1. **Wave cancellation and resume parity**
   - Promise barriers hold wave 1 (`specialist-a` and `specialist-b`) in flight
     while `specialist-c` and `specialist-d` have not started.
   - `specialist-a` resolves and aborts the `AbortController` signal while
     `specialist-b` remains in flight, confirming the second wave is not
     dispatched before draining.
   - After draining `specialist-b`, the actual returned ledger and detached
     outputs are saved and a premature `finish` dispatch is rejected with
     `Workflow node is not ready` without invoking the `finish` handler.
   - Resuming `dispatchWorkflowBranch` with the saved ledger, saved outputs, and
     a fresh `AbortSignal` runs only `specialist-c` and `specialist-d`. Each
     specialist and `parallel_branch` handler is invoked exactly once across
     both runs.
   - Dispatching `finish` once all four required contributions exist produces
     the same normalized findings, per-agent contributions, decision, and check
     conclusion as the uninterrupted direct run.

2. **Failing in-flight sibling on drain**
   - The same wave-1 cancellation barrier lets `specialist-a` succeed and abort
     while `specialist-b` rejects with a synthetic error during drain.
   - Resuming with a fresh signal does not re-run `specialist-a` or
     `specialist-b`, completes `specialist-c` and `specialist-d`, records
     `specialist-b` as `failed`, marks `finish` as prevented in
     `replayWorkflowGraph`, and rejects `finish` dispatch without invoking the
     `finish` handler.

## Scope and limits

This is synthetic, in-process evidence for `dispatchWorkflowBranch` and
`dispatchWorkflowNode` using mock specialists. It does not remove the
pre-Temporal M1 runner, register Temporal workflows, run real scanners or
models, persist ledgers externally, or call GitHub or Temporal. Any migration
or Temporal equivalence claim still needs separate corpus and runtime evidence.
