# Journey event path coverage

`compareJourneyEventPathCoverage` compares caller-scoped journey flow graphs
to find successful terminal outcomes that previously required a selected
analytics event and can now be reached along a path that avoids emitting it.

## Scope and semantics

- Callers supply one target `event` name and two inventories (`before` and
  `after`), each marked `complete` or incomplete.
- Each flow is scoped by its exact `flowId` and declares a `startStateId`,
  explicit `successTerminals`, and transitions (`stateId`, `actionId`,
  `nextStateId`). Identical action or state names in different flows are never
  merged.
- Transition emissions (`emittedEvents`) distinguish missing inventories from
  known empty sets: an empty array (`[]`) means the caller confirmed that the
  transition emits no events, while omitting `emittedEvents` marks the flow
  `inconclusive` with reason `missing-emissions`.
- For each complete matched flow with known emissions, reachability is computed
  using iterative BFS with a `visited` set (so self-loops and cycles terminate):
  1. `beforeAll`: reachable from `before.startStateId` using all edges.
  2. `beforeWithoutEvent`: reachable from `before.startStateId` excluding edges
     that emit `event`.
  3. `afterWithoutEvent`: reachable from `after.startStateId` excluding edges
     that emit `event`.
- An `event-bypassable` diagnostic is reported only for a successful terminal
  present in both revisions that was in `beforeAll`, was not in
  `beforeWithoutEvent`, and is in `afterWithoutEvent`. Unreachable terminals
  and outcomes where the event relocated to an earlier common step are not
  flagged.
- Outgoing edges are sorted deterministically by `(stateId, actionId,
nextStateId)` before BFS, retaining one stable shortest `bypassPath` per
  newly affected terminal outcome.
- Input sizes are bounded (`1_000` flows, `1_000` success terminals per flow,
  `5_000` transitions per flow, `20_000` total transitions, `1_000` events per
  transition, `128`-character labels).

## Evidence limits

This helper is an internal, offline comparison of caller-provided graphs and
emission inventories inside `@ctr/evidence`. It does not inspect source code,
verify that normalization covered a full revision, execute an application, or
infer actual user activity or production event volume. All diagnostics carry
`evidenceLevel: 'model_inferred'`, and the module is not wired into shared
exports or live JourneyWise runtime execution.
