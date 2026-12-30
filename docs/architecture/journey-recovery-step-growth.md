# JourneyWise recovery step growth

`compareJourneyRecoveryStepGrowth` compares the minimum number of caller-classified
user actions required to satisfy equivalent recovery goals from reachable UI error
states across two normalized journey snapshots. It detects regressions where
recovery remains possible but requires strictly more user actions than before,
while reporting total loss of recovery separately under `losses`.

## Supported input

- Revisions contain up to `1,000` flows, `10,000` states, `20,000` edges and
  `10,000` goals per revision, matching `journey-recovery-paths.ts`.
- Identifiers use bounded ASCII tokens (`[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}`).
  Optional sources require a safe relative path (no leading `/`, no `..`
  segments, length `<= 512`) and a positive safe integer line.
- Duplicate flow IDs within a revision, duplicate state IDs within a flow,
  duplicate goal IDs within an error state and duplicate target state IDs within
  a goal are rejected as invalid input.
- Each edge is classified by the caller as `automatic` (cost `0` user actions) or
  `user` (cost `1` user action). Dangling edges whose endpoints are not present
  in the flow's states are ignored during traversal.
- Each recovery goal has a stable `id`, a `kind` (`retry` or `return`) and a
  non-empty list of `targetStateIds`. Goals are compared only when matched by
  `id` on the same `(flowId, errorStateId)` with identical `kind` and identical
  set of `targetStateIds`.

## Semantics

- Only matched flows with `status: 'complete'` and a valid `startStateId` in both
  revisions are compared. Incomplete or ambiguous flows, missing flows and error
  states unreachable from `startStateId` are inconclusive and produce no output.
- Incompatible goal definitions (changed `kind` or changed target set) are
  inconclusive and produce neither a finding nor a loss.
- Minimum user actions are computed by layered 0-1 BFS. Automatic edges stay on
  the same user-action level and increment hop count, so automatic cycles
  terminate as soon as states are settled.
- When a goal remains reachable with a strictly larger minimum user-action count,
  the helper emits a finding containing `previousMinUserActions`,
  `headMinUserActions`, `deltaUserActions` and a deterministic head `witness`
  chosen by minimum user actions, then minimum hops, then canonical sorted
  state/edge order.
- When a previously reachable goal becomes unreachable in the head graph, the
  helper emits a separate entry in `losses` with `reason: 'unreachable_goal'`.
- Findings and losses retain the head error state's optional `source` and carry
  `evidenceLevel: 'model_inferred'`.

## Limitations

- The helper is internal, deterministic and offline: it performs no I/O, does not
  contact services, does not run a browser and does not infer UI intent or edge
  costs from text.
- Callers own graph normalization, completeness declarations, transition
  classification (`automatic` vs. `user`), revision binding and source
  attribution.
- This supported subset models minimum unweighted user-action counts only; it
  does not measure elapsed time, cognitive load, accessibility barriers or real
  user outcomes.
- It does not compare goals whose `targetStateIds` or `kind` changed across
  revisions, and it does not report added/removed error states or goals.
