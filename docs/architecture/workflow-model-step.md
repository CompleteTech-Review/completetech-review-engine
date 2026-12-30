# Offline workflow model step

`executeWorkflowModelStep` composes one validated `model_turn` with the existing
turn context builder and an injected synthetic executor. The caller must authorize
and pin the complete workflow, binding, admitted base, and any predecessor material.
The node is checked for structural validity here, but the individual node cannot
establish graph validity, authorization, provenance, or registry availability.
The builder already enforced base integrity and matching run, head, predecessor and
model for continuation before this operation was added.

Fresh turns reject prior material; continued turns use the node's sole dependency
and pinned provider, model and revision. The context budget is in UTF-8 bytes. The
executor receives the context, binding, node identity, model, output-token and cost
ceilings, an absolute deadline, and an abort signal. The deadline is the earlier of
the trusted caller's deadline and the node timeout measured from entry. Expired or
cancelled work is refused before invocation. A pending operation is rejected and
its signal aborted on cancellation or timeout, including late results; the executor
must cooperate to actually stop work. Synchronous blocking cannot be preempted.
The caller's signal is captured once when the turn starts and is used for all
cancellation checks, listener registration and listener cleanup. Replacing a signal
property on the input while the executor is pending cannot transfer cancellation
ownership to another turn. A late executor result remains discarded after cancellation.

A completed result must match the binding, node and model, and report nonnegative
integer output tokens and cost within the node ceilings. Its output is limited to
8 MiB and is not included in the returned outcome, which contains only identity and
usage. The synthetic executor is responsible for honest token and cost accounting;
this boundary cannot independently count provider tokens or enforce spend after a
non-cooperative executor starts. Failures reject rather than recording completion.
The outcome is in-memory metadata, not a persisted stage record or approval.

No live registry, provider, persistence, scheduler or publication is connected.
Other node types and the issue's full stage-record acceptance remain open. Original
specification sections remain unavailable as described in the workflow document
contract; no owner or live acceptance is claimed.
