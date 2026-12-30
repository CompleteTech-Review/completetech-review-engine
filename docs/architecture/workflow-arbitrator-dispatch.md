# Offline workflow arbitrator dispatch

`createArbitratorHandler` constructs an offline `arbitrator` handler for
`dispatchWorkflowNode` using the existing `arbitrateOfflineFinding` export from
`@ctr/review`.

## Boundary and inputs

The caller must authenticate the run configuration, pinned workflow document,
expected run head SHA, and predecessor outputs before invoking dispatch.

`createArbitratorHandler` binds the handler to:

- `arbitrator`: the configured `{ agent, manifestVersion }` identity. Dispatch
  fails if the pinned `arbitrator` node does not match.
- `headSha`: the expected 40-character lowercase hexadecimal commit SHA for the
  run. Finding, optional vote, and verifier `headSha` fields must match.
- `sources`: an explicit trusted mapping from direct predecessor node IDs:
  - `findingNodeId`: supplies `{ producerVendor, finding, evidenceRefs? }`.
  - `voteNodeIds`: non-empty list of distinct node IDs, each supplying
    `{ vote, headSha?, evidenceRefs? }`.
  - `verifierNodeId` (optional): supplies `{ verifier, evidenceRefs? }`.

All mapped source IDs must be unique, listed in the node's direct `dependsOn`,
and present in `dependencies`. Non-dependency nodes, ambiguous mappings,
duplicate voter agent IDs, and inputs targeting a different finding ID or head
SHA are refused before `arbitrateOfflineFinding` is invoked.

Only the expected plain fields are picked and forwarded to
`arbitrateOfflineFinding`. Thrown errors use bounded static messages and do not
include input values or raw model output.

## Output and human review

On valid inputs, the handler returns:

- `arbitrator`: the configured identity.
- `headSha`: the pinned run head SHA.
- `decision`: the unmodified `OfflineArbitrationDecision` from
  `arbitrateOfflineFinding`.
- `evidenceRefs`: deduplicated, codepoint-sorted evidence references from the
  finding, votes, and verifier.
- `unresolvedHumanReview`: `true` when `decision.outcome === 'human_review'`.
  This keeps human review requests visible as unresolved product work even
  though `dispatchWorkflowNode` records the node execution as `succeeded`.
- `sources`: a copy of the configured source node ID mapping.

When `verifierNodeId` is omitted, no verifier record is passed to
`arbitrateOfflineFinding`, so an active reproduced blocker dispute returns
`human_review` with reason `verifier_evidence_missing`.

## Non-goals

This adapter does not define new severity thresholds, consensus or signoff
rules, durable persistence, retries, timeouts, Temporal registration, or live
model calls. Replaying an already completed arbitrator node returns
`already_completed` through `dispatchWorkflowNode` without invoking the
handler.

- [Adapter implementation](../../apps/worker/src/workflow-arbitrator-dispatch.ts)
- [Unit tests](../../apps/worker/test/workflow-arbitrator-dispatch.test.ts)
- [Offline finding arbitration](offline-finding-arbitration.md)
- [Offline workflow node dispatch](workflow-node-dispatch.md)
