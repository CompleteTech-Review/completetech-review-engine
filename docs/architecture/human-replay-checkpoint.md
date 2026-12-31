# Human replay checkpoint

`replayHumanWorkflowGateWithCheckpoint` is an internal helper in `@ctr/core`
that wraps `replayHumanWorkflowGate` to close the cross-batch observation
ordering gap documented in [human-gate-clock-order.md](human-gate-clock-order.md).

Each call returns an owned `HumanReplayCheckpoint` containing cloned copies of:

- `state`: the gate's `HumanGateState` (including original `startedAt` and `deadline`)
- `ledger`: the `WorkflowCompletionLedger`
- `workflow`: the pinned workflow identity (`key`, `version`, `contentDigest`)
- `lastObservedAt`: the integer millisecond timestamp of the last accepted observation

When resuming from a checkpoint, the helper verifies that:

- the checkpoint matches the supplied `runId` and `nodeId`
- the checkpoint's pinned `workflow` identity and `ledger` pin match the supplied
  `document` and `contentDigest`
- `lastObservedAt` does not precede the gate's `startedAt`
- `state.status` is consistent with `lastObservedAt` and `state.deadline`: a
  `pending` checkpoint cannot have `lastObservedAt >= deadline`, and an
  `incomplete` (timed-out) checkpoint cannot have `lastObservedAt < deadline`; a
  `completed` checkpoint may carry a `lastObservedAt` at or beyond `deadline`
  from late duplicate observations
- the supplied observation batch is captured once into a dense array of plain
  objects (including `at` and any supplied `signal` / `roleCheck` fields) before
  ordering checks, delegation to `replayHumanWorkflowGate`, and recording
  `lastObservedAt` — sparse arrays, non-safe-integer timestamps, and decreasing
  timestamps are rejected without reading getters multiple times or allowing
  later observations to mutate earlier snapshots
- if `observations` is non-empty, its first captured observation timestamp is
  greater than or equal to `checkpoint.lastObservedAt` (rejecting backdated
  observations even when they are still later than `startedAt`)

Equal timestamps remain permitted across batches. Empty batches preserve the
original `startedAt`, `deadline` and `lastObservedAt`. All signal matching, role
checking, within-batch ordering, timeout precedence and terminal replay behavior
are delegated to `replayHumanWorkflowGate` using the captured dense snapshot.

Rejected calls throw before constructing or returning a new checkpoint, leaving
the caller's checkpoint and inputs unchanged. Inputs and returned checkpoints are
cloned so callers cannot mutate the owned state across calls.

This helper stays internal to `@ctr/core` and is not exported from the public
package entrypoint. Public schemas, storage persistence and Temporal wiring are
unchanged; durable checkpoint storage, trusted clock supply, serialized delivery
and authoritative role checks remain responsibilities of the runtime boundary.
