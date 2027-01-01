# Arbitration stage observations

[apps/worker/test/arbitration-stage-observations.test.ts](../../apps/worker/test/arbitration-stage-observations.test.ts)
exercises the real `createArbitratorHandler` through `dispatchWorkflowNodeWithObservation`
using the pinned workflow graph and predecessor fixtures from
[workflow-arbitrator-dispatch](workflow-arbitrator-dispatch.md) and an injected
deterministic clock.

## What these in-memory records establish

Each executed arbitration dispatch returns a single `WorkflowStageObservation`
alongside the unmodified `WorkflowNodeDispatchResult`. The tests verify that:

- **Identity and timing:** `run` (`tenantId`, `runId`), `workflow` (`key`, `version`,
  `contentDigest`), `node` (`id: 'arbiter'`, `type: 'arbitrator'`), `startedAt`, and
  `finishedAt` match the dispatch contract and deterministic clock samples.
- **Execution status vs. arbitration decision:** The observation `status` reflects only
  whether node dispatch succeeded or failed, never whether arbitration resolved the
  dispute favorably:
  - A resolved dispute with valid verifier evidence (`decision.outcome === 'veto'`,
    `unresolvedHumanReview === false`) records `status: 'succeeded'`.
  - An unresolved human review with missing verifier evidence
    (`decision.outcome === 'human_review'`, `reason === 'verifier_evidence_missing'`,
    `unresolvedHumanReview === true`) also records `status: 'succeeded'`.
  - Invalid verifier evidence (head SHA mismatch, finding ID mismatch, or malformed
    verifier reference) causes the handler to fail and records `status: 'failed'` with
    dispatch outcome `handler_failed`.
- **Bounded payload:** The observation contains only `run`, `workflow`, `node`,
  `startedAt`, `finishedAt`, and `status`. Finding bodies, vote bodies/rationales,
  evidence contents, and evidence references are omitted from the observation, and
  handler failure results do not leak canary input values.
- **Replay idempotency:** Replaying from a ledger that already contains the committed
  arbitrator record returns `{ kind: 'already_completed', nodeId: 'arbiter' }` with no
  observation and without re-invoking the handler.
- **Pre-dispatch guards:** A stale ledger `contentDigest` or unmet predecessor
  dependencies reject before the arbitrator handler runs and emit no observation.

## What remains outside this scope

These records are in-memory return values produced in an offline unit test. They do
not establish:

- Temporal workflow execution, activity registration, retries, or timeouts.
- Durable persistence or atomic commit of completion records, outputs, and observations.
- Telemetry export, aggregation, alerting, or retention.
- Complete coverage of specification §13 stage records.

See also [offline workflow stage observations](workflow-stage-observations.md) and
[offline workflow arbitrator dispatch](workflow-arbitrator-dispatch.md).
