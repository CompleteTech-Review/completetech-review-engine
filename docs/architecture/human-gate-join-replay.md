# Human gate replay at a join

`replayHumanWorkflowGate` replays one human node at a time. For a pinned graph
with two independent human nodes feeding a join, each call uses the same
completion ledger and names only the gate whose state it restores. The gate
states remain separate snapshots; a completed gate contributes its one
`succeeded` record to the ledger, while a pending gate contributes no record.

The replay test interleaves observations across gates with distinct required
roles, start times and deadlines. A signal naming the other node is ignored by
the current gate, and a revoked role leaves its matching gate pending. Restored
states retain their original deadlines, and both completion orders produce the
same terminal gate states, ledger and graph result as replaying each gate's
observations without a checkpoint between start and completion.

The join remains blocked until both human predecessors succeed. A signal at
one gate's exact original deadline times that gate out, even when the signal's
role check allows it; the failed record prevents both the join and finish.
These checks use serialized integer timestamps and in-memory state and ledger
copies. They do not exercise timers, authorization services, workflow
registration or a persistence implementation.
