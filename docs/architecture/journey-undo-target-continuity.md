# JourneyWise undo target continuity checks

`checkJourneyUndoTargetContinuity` is an internal offline helper in
`packages/evidence/src/journey-undo-target-continuity.ts` that reviews
caller-normalized journey graph snapshots for a retained reversible action whose
explicit undo transition is now missing or returns to a different originating
state.

## Behavior

- **Identity matching:** Retained actions are matched strictly by
  `(flowId, actionId, sourceStateId)`. Reused state and action names in
  different flows stay isolated.
- **Explicit pairing only:** Analysis is limited to actions with an
  independently declared `undoPairs` entry associating `(sourceStateId, actionId)`
  with an explicit `undoActionId`. Unpaired transitions, edges with
  `role: 'other'`, and browser-back-style transitions are ignored.
- **Changed intermediate state allowed:** Each snapshot resolves the forward
  edge from `(flowId, sourceStateId, actionId)` to its current intermediate
  state and checks the explicit `undoActionId` edge from that intermediate state.
  Replacing an intermediate confirmation state while still returning to
  `sourceStateId` produces no finding.
- **Two origins sharing a confirmation page:**
  - When each origin declares a distinct `undoActionId`, each pair resolves
    independently from the shared confirmation state; redirecting one origin's
    undo to the other origin is reported as `wrong-undo-target`.
  - When multiple undo edges share the same `(intermediateState, undoActionId)`,
    the helper reports `ambiguous-outcome` instead of assuming browser history.
- **Removed actions skipped:** Pairs or forward edges removed from `after` are
  not retained reversible actions and produce no violation findings.
- **Distinguished outcomes:**
  - Findings: `wrong-undo-target` (redirect to a different valid state) and
    `missing-undo` (no explicit undo edge from the retained intermediate state).
  - Inconclusive: `incomplete-snapshot`, `missing-flow`, `incomplete-flow`,
    `incomparable-undo-pair`, `incomplete-transition` (dangling state
    references), and `ambiguous-outcome` (multiple matching edges or
    `conditional`/`ambiguous` outcomes).
- **Short witnesses:** Findings and edge-level inconclusive entries include
  concise `before` and `after` transition witnesses (`forward`, plus `undo` or
  bounded sorted `undoCandidates`).
- **No label or data-restoration inference:** Optional state `label` fields are
  never inspected, and the helper never assumes a browser back operation or
  infers data restoration.
- **Deterministic output:** Both `findings` and `inconclusive` are sorted
  lexicographically before output truncation is applied.

## Input and output limits

All limits are exported as `JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS` and enforced
on both `before` and `after` snapshots (including incomplete snapshots):

| Limit                  | Value  | Purpose                                              |
| ---------------------- | ------ | ---------------------------------------------------- |
| `maxFlows`             | 1,000  | Maximum flows per snapshot                           |
| `maxStatesPerFlow`     | 5,000  | Maximum states per flow                              |
| `maxTotalStates`       | 10,000 | Maximum total states per snapshot                    |
| `maxEdgesPerFlow`      | 10,000 | Maximum transition edges per flow                    |
| `maxTotalEdges`        | 20,000 | Maximum total transition edges per snapshot          |
| `maxPairsPerFlow`      | 5,000  | Maximum declared undo pairs per flow                 |
| `maxTotalPairs`        | 10,000 | Maximum total declared undo pairs per snapshot       |
| `maxFindings`          | 1,000  | Maximum findings returned (`findingsTruncated`)      |
| `maxInconclusive`      | 1,000  | Maximum inconclusive items (`inconclusiveTruncated`) |
| `maxWitnessCandidates` | 8      | Maximum candidate undo edges included per witness    |
| `maxIdLength`          | 128    | Maximum length of flow, state, and action IDs        |
| `maxPathLength`        | 512    | Maximum length of relative source paths              |

Identifiers must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Optional
source paths must be relative (no leading `/` or `..` segments) with positive
safe integer lines. Duplicate flow IDs, duplicate state IDs, duplicate
`(flowId, actionId, sourceStateId)` undo pairs, and duplicate identical edges
are rejected as `invalid normalized input`.

## Evidence ceiling

The top-level result and every finding and inconclusive entry carry
`evidenceLevel: 'model_inferred'`. The helper performs no I/O, does not execute
browsers or sandboxes, and makes no runtime claims. It remains internal and is
not exported from the `@ctr/evidence` package entrypoint.
