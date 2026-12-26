# Offline partial write receipt projection

The pure `projectPartialWriteReceipt` function in
`packages/planner/src/partial-write-receipt.ts` projects an ordered object diff
and evidence for one repository, session, draft version and draft digest. The
caller supplies evidence in receipt transition order: `begin_write` records the
start time before a create or update attempt, and `read_back` supplies the
observation or null. A no-op is verified by readback alone. The binding on every
event must match. The caller must establish the plan's approval, ordering and
binding, the authenticity and scope of observations, and the durable recording
of starts before dispatch.

The result lists verified objects in plan order, counts each verified ID once
by action, lists the current pending attempt and remaining unstarted entries,
and identifies the first unresolved entry with its status. A mutation remains
pending if its response is lost, or a readback is absent or mismatched; a later
matching readback can verify it. An identical start or verified readback replay
is harmless. Conflicting starts, conflicting verified readbacks, duplicate IDs,
out-of-order evidence and different bindings are rejected. For a no-op, a
missing or mismatched readback is rejected without reporting it verified.

This is a progress projection, not authorization, a durable writer, a retry
scheduler, a final receipt or a comment. A resumer must reconcile a pending
attempt before any new mutation and must provide trustworthy evidence. The
projection cannot prove that evidence is complete or current, that a create
really happened, or that any remote write is safe. Live serialization,
concurrency control, pacing, readback and GitHub integration remain downstream
work described in the [write receipt contract](planner-write-receipt.md).
