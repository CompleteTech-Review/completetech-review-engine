# Offline workflow stage observations

`dispatchWorkflowNodeWithObservation` is an internal, opt-in wrapper around
`dispatchWorkflowNode`. The caller supplies the existing dispatch input, a run
identity (`tenantId` and `runId`, each 1–128 characters), and a deterministic clock
that returns finite millisecond timestamps. The wrapper returns the dispatch result
unchanged and, only for `executed` results, a separate observation containing the
run identity, validated workflow key/version and supplied digest, validated node ID
and type, start and finish timestamps, and terminal `succeeded` or `failed` status.

The wrapper captures the workflow and node identity from a validated document
snapshot before dispatch. A handler can mutate its node argument while it runs; that
cannot change the observation identity. Start time is sampled before dispatch and
finish time after it returns. A non-finite start time rejects before dispatch can
invoke a handler. A non-finite finish time or backwards clock rejects instead of
returning invalid evidence.

Completed replays and unavailable handlers return their original result without an
observation. Invalid pins, non-ready nodes, rejected events, and dependency-copy
preflight errors continue to reject and do not produce observations. Executed handler
failures use dispatch's sanitized `handler_failed` result; the observation records
only terminal status and never includes handler error text. Trigger, routing, scanner,
specialist, model-turn, context-transform, and other supported dispatch paths use the
same wrapper boundary.

Observations are in-memory return values only. This helper adds no payload capture,
exporter, persistence, retry, or concurrency control. It is partial offline execution
evidence and does not claim complete coverage of specification §13 stage records.
Callers remain responsible for serializing dispatch and atomically storing terminal
records and outputs as described in [workflow node dispatch](workflow-node-dispatch.md).
