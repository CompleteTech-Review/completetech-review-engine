# Queue attempt binding continuity

Before calling `store.markAttempted`, the queue orchestrator validates and freezes
the prepared workflow handoff (`expected`) against the trusted tenant, delivery
reference, head SHA, pull request number and configured Temporal topology.
Previously, the normal start and confirmation-only paths replaced `handoff`
with the object returned by `store.markAttempted` without re-checking its
identity fields or state transition.

The orchestrator now snapshots the returned attempt and verifies that every
stable binding field matches `expected` before acting on it:

- `referenceId`
- `tenantId`
- `runId`
- `snapshotId`
- `headSha`
- `contentHash`
- `repository`
- `pullNumber`
- `workflowId`
- `inputDigest`
- `namespace`
- `orchestratorQueue`
- `agentQueue`

Only the handoff store's documented state transitions are accepted:

- `prepared` -> `prepared` (held draft, without `confirmOnly`)
- `prepared` -> `starting` or `starting` -> `starting` (optionally with
  `confirmOnly: true`)
- `prepared` / `starting` / `started` -> `started` with a `temporalRunId`
  (optionally with `confirmOnly: true`, preserving an existing `temporalRunId`
  when `expected` was already `started`)

Any other state (including `cancelled`), unexpected `confirmOnly` flag, or
mismatched binding throws through the existing recoverable error handler,
returning `{ kind: 'unavailable', reason: 'handoff_failed' }` without calling
`temporal.ensureStarted`, `temporal.findStarted`, `store.confirmStarted`, or
`queue.delete`. Held-draft behavior is retained when a `prepared` handoff stays
`prepared` with an identical binding.

`apps/worker/test/queue-attempt-binding-continuity.test.ts` exercises identity
mismatches, invalid state transitions, held-draft handling, allowed transitions,
and recovery across orchestrator recreation and redelivery with a fresh receipt
on both the starting and confirmation-only paths using a local handoff store.

This verifies deterministic orchestrator behavior at its local ports. It does
not establish broker durability, deployed Temporal RPC behavior, database
transaction isolation, hosted alerts, or live review execution.
