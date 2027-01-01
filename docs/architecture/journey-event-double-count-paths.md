# Journey event double-count paths

`compareJourneyEventDoubleCountPaths` compares caller-scoped journey flow
graphs to find caller-designated once-per-journey analytics events that can now
fire at least twice along a completed journey, even though each transition emits
the event at most once.

## Scope and semantics

- Callers supply two inventories (`before` and `after`), each marked `complete`
  or incomplete. Event names and required frequency are caller-supplied; no
  event names are hard-coded.
- Each flow is scoped by its exact `flowId` and declares a `startStateId`,
  explicit `successTerminals`, explicit `oncePerJourneyEvents`, and transitions
  (`stateId`, `actionId`, `nextStateId`). Identical state or action names in
  different flows are never merged, and an event designated once per journey on
  one flow is not checked on another.
- Transition emissions (`emittedEvents`) distinguish missing inventories from
  known empty sets: an empty array (`[]`) means the caller confirmed that the
  transition emits no events, while omitting `emittedEvents` marks the flow
  `inconclusive` with reason `missing-emissions`. Each transition's emissions
  are normalized into a set so a transition contributes at most one occurrence
  of a given event.
- For each complete matched flow with known emissions and each event in the
  current flow's `oncePerJourneyEvents`, the helper runs iterative BFS over the
  product state `(stateId, count)` where `count` is bounded to `{0, 1, 2}`
  (capped at `2`). This guarantees termination on arbitrary retry loops and
  cycles.
- An `event-double-counted` diagnostic is reported when a successful terminal
  is reachable at `count = 2` in `after` and was not already a double-counted
  successful terminal in `before`. Mutually exclusive branches and abandoned
  paths that do not reach a success terminal are not flagged.
- Flows, `oncePerJourneyEvents`, `successTerminals`, and transitions are sorted
  deterministically (`(stateId, actionId, nextStateId)` for transitions) so BFS
  retains one stable shortest witness `path` per affected `(flowId, event,
terminalStateId)`.
- Input sizes are bounded (`1_000` flows, `1_000` success terminals per flow,
  `1_000` once-per-journey events per flow, `5_000` transitions per flow,
  `20_000` total transitions, `1_000` events per transition, `128`-character
  labels). Duplicate flow IDs, terminal IDs, once-per-journey event names, and
  transition identities `(stateId, actionId, nextStateId)` are rejected.

## Evidence limits

This helper is an internal, offline comparison of caller-provided graphs and
emission inventories inside `@ctr/evidence`. It does not inspect source code,
verify that normalization covered a full revision, execute an application, or
infer actual user activity or production event volume. All diagnostics carry
`evidenceLevel: 'model_inferred'`, and the module is not wired into shared
exports or live JourneyWise runtime execution.
