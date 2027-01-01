# Human gate workflow replay

`replayHumanWorkflowGate` composes `replayWorkflowGraph`, `startHumanGate` and
`transitionHumanGate` for one human node in a pinned workflow. It validates the
document and the ledger's key, version and digest, and starts a new gate only
when graph replay classifies that node as ready. A restored pending gate also
requires the node to be ready in the supplied ledger, so it cannot resume while
predecessors are waiting or after a predecessor has prevented it. The caller
binds `runId` to the same run as the supplied ledger and immutable document; the
helper checks the run identity in restored state and signals but does not authenticate the caller
or establish that binding itself.

The first serialized observation supplies the start time for a new gate. Before
starting or advancing the gate, `replayHumanWorkflowGate` snapshots the supplied
observation batch once via the internal `snapshotObservations` helper (shared
with `replayHumanWorkflowGateWithCheckpoint`). Each observation's timestamp,
optional `signal`, and `roleCheck` fields are read once from a dense array,
validated as safe non-negative integers in non-decreasing order, and reused for
gate start, ordering checks, and deadline transitions. Later getter mutations
or elements appended during traversal are ignored, and sparse batches are
rejected without mutating caller inputs. A restored state must match the run,
node, required role and timeout in the pinned configuration. Its original
`startedAt` and `deadline` are retained on resume; the deadline is not
restarted. Observations are applied in supplied order using integer millisecond
timestamps. The caller supplies a trusted clock and must serialize concurrent
observations and gate transitions. Cross-batch clock ordering remains owned by
`replayHumanWorkflowGateWithCheckpoint`. No wall clock, timer, authorization
lookup or I/O is used by the helper.

Each signal carries a caller supplied `roleCheck`. This value must represent an
authoritative authorization check for that signal at intake time. A revoked,
wrong role, wrong run or wrong node check leaves the gate pending. The helper
does not define a role policy and cannot prove the supplied authorization result
is fresh or genuine; the caller owns that boundary.

A pending gate does not add a completion record. An allowed signal strictly
before the deadline records `succeeded`; at or after the deadline, timeout
records `failed`, even if an allowed signal is present at that timestamp. Under
the existing ledger contract, a failed predecessor makes downstream nodes
`prevented`, so a timed out gate cannot make `finish` ready or completed. A
terminal state remains terminal when duplicate observations arrive. Restoring a
terminal state requires its matching terminal ledger record; restoring a
pending state with a record is rejected.

This helper is deterministic replay for one gate. Durability, atomic signal and
timeout arbitration, wake-up delivery, trusted authorization, and run to pin
binding remain responsibilities of the workflow runtime and its persistence
boundary.
