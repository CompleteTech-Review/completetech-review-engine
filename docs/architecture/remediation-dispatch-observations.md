# Observed `re_review` remediation dispatch

`apps/worker/test/remediation-dispatch-observations.test.ts` exercises
`dispatchWorkflowNodeWithObservation` with `executeRemediationCycles` as the
`re_review` node handler and a locked in-memory `CycleStore`. It uses injected
clocks and synthetic verification operations only, with no production
persistence, network access, or workflow activation.

## Node execution vs. verification cycles

A workflow node dispatch and the remediation verification cycles performed
inside it are tracked separately:

- Each executed dispatch of the `re_review` node produces exactly **one**
  bounded `WorkflowStageObservation` containing run identity, pinned workflow
  metadata, node identity and type, start/finish timestamps, and terminal
  `succeeded` or `failed` status.
- Observations never copy `evidenceRefs` or handler error details.
- Verification cycles are recorded separately in the `CycleStore`, one
  `CycleRecord` per completed verification cycle with its own `cycle` number,
  `scope`, `outcome`, and `evidenceRefs`.

## What the test establishes

- **Immediate resolution**: resolving on cycle 1 yields one `succeeded` stage
  observation without evidence references and one `resolved` cycle record.
- **Final permitted cycle resolution**: resolving on cycle 3 of 3 yields a
  single `succeeded` stage observation for the node execution and three distinct
  cycle records (`unresolved`, `unresolved`, `resolved`).
- **Cap exhaustion**: remaining unresolved through `maxIterations` returns
  `{ outcome: 'incomplete', cycles: 3 }` with a `succeeded` dispatch result and
  one `succeeded` observation, while all three cycle records remain
  `unresolved`.
- **Failing append before commit**: an append error returns a sanitized
  `handler_failed` result and one `failed` observation with no leaked error text
  and no committed cycle record.
- **Restart from a committed cycle prefix**: when append throws after committing
  cycle 1, the failed dispatch emits one `failed` observation with no leaked
  error text. Restarting with the same pinned ledger and a store initialized
  with the committed cycle prefix skips cycle 1, verifies only cycles 2 and 3,
  and emits one `succeeded` observation for the restarted dispatch.
- **Completed node replay**: once the pinned ledger marks `rerun` as
  `succeeded`, dispatching again returns `already_completed` with no observation,
  no verification call, and no store append.

## Local Vitest command

```bash
pnpm --filter @ctr/worker exec vitest run test/remediation-dispatch-observations.test.ts --maxWorkers=1
```

## Limits

This test covers in-memory handler composition only. It does not exercise
durable database storage, cross-process locking, Temporal activity/workflow
activation, or policy approval for repeatable automated verification operations.
