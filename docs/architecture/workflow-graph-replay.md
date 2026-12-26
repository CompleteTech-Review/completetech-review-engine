# Workflow graph replay

`replayWorkflowGraph(document, contentDigest, ledger)` in `@ctr/core` classifies
one workflow using terminal stage records. It revalidates the document with
`WorkflowDocumentSchema` and accepts at most 128 records, one per node. The ledger
contains the definition `key`, `version`, a lowercase 64-character hex
`contentDigest`, and `records` with `nodeId` and `status` (`succeeded` or
`failed`). The caller supplies the same digest separately for the pinned document;
all three pin fields must match. The helper compares digest strings: it does not
hash the document or establish a canonical serialization. The caller must compute,
verify and durably bind the digest to the exact immutable document and run.

All output arrays are sorted by node ID using JavaScript's default string ordering.
`completed` includes both successful and failed terminal nodes. An unrecorded node
is `ready` only if every direct predecessor succeeded, `prevented` if any ancestor
failed, and otherwise `waiting`. Missing records are never successes. Unknown or
duplicate records, invalid statuses, and records whose direct predecessors are not
all recorded as successful are rejected, regardless of record order. The helper
does not mutate its inputs or perform side effects. Concurrent branch completions
may be supplied in any order, but the caller must provide a consistent snapshot and
coordinate dispatch and durable recording to avoid duplicate execution.

This is deterministic graph classification, not a Temporal interpreter or a proof
of durable replay. It does not implement retries, cancellation, execution, concurrency
limits, stage-specific behavior, persistence, authorization or publication. In
particular a ready finish node does not mean review approval. The document schema
already rejects outer cycles and bounds re-review iterations; enforcing those
iterations within an executing stage remains future work.
