# Observations from pinned workflow resume

`resumePinnedWorkflowNodeWithObservation` resumes one node and returns the same
dispatch result shape used by `dispatchWorkflowNodeWithObservation`, with bounded
metadata when the node actually executes. Its run identity comes from the tenant
in the authorized pinned selection and the run ID bound to the checked completion
snapshot. The workflow key, version, digest and node type come from the pinned
document returned by `readPinnedWorkflow` after its pin checks pass.

The ordinary `resumePinnedWorkflowNode` and the observed entry point share one
resume validation and one pinned lookup. Both check snapshot bindings, input drift,
ledger identity and document pin before dispatch. A newer template revision does
not change the workflow selected by the run. Changed snapshot inputs during the
lookup reject before dispatch and before the observation clock is sampled.

Only an `executed` result has an observation. Repeated completion and an
unavailable handler return their original result without metadata. Successful and
failed handlers both produce bounded execution metadata; the record contains only
terminal status and does not copy node outputs or handler error text.

Observations are returned in memory. This adds no durable storage, retry policy,
or concurrency control. Callers still serialize dispatch and atomically persist
terminal records and outputs as described in [pinned node resume](resume-pinned-node.md).

`apps/worker/test/pinned-resume-observations.test.ts` uses the local reader double
to cover a newer revision, changed inputs during lookup, repeated completion, a
missing handler, and handler failure with private output.
