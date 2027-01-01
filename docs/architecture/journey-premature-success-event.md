# Journey premature success event

`compareJourneyPrematureSuccessEvents` compares caller-scoped journey flow
graphs to detect a success analytics event that can newly occur along a path
ending in an explicitly classified cancellation or failure terminal.

## Scope and semantics

- Extends the normalized flow vocabulary of `journey-event-path-coverage`
  locally with `nonSuccessTerminals`, each carrying a `stateId` and an explicit
  `kind` (`'cancelled'` or `'failed'`). A state cannot be classified as both a
  success terminal and a non-success terminal.
- Callers supply one target `event` name and two inventories (`before` and
  `after`), each marked `complete` or incomplete. Only flows present in both
  inventories are compared, and identical state or action names in different
  flows are never merged.
- Transition emissions (`emittedEvents`) distinguish missing inventories from
  known empty sets: an empty array (`[]`) means the caller confirmed that no
  events are emitted, while omitting `emittedEvents` marks the flow
  `inconclusive` with reason `missing-emissions`. Incomplete inventories or
  flows are likewise reported as `inconclusive`.
- For each complete matched flow with known emissions, iterative BFS searches
  the product state `(stateId, emitted)` starting from `(startStateId, false)`,
  where `emitted` tracks whether `event` has fired on any transition taken so
  far. Search stops at every terminal state (both `successTerminals` and
  `nonSuccessTerminals`), so edges beyond a terminal are never traversed.
- Tracking `(stateId, emitted)` keeps paths that reach a shared state with and
  without emission distinct and terminates cleanly on retry loops and cycles.
- A `premature-success-event` diagnostic is reported only for a non-success
  terminal present in both `before` and `after` where `(terminalStateId, true)`
  was not reachable in `before` and is reachable in `after`.
- Outgoing transitions are sorted deterministically by
  `(stateId, actionId, nextStateId)` before BFS, returning a shortest ordered
  `witnessPath` with each step marked `emitsEvent: boolean`.
- Input sizes are bounded (`1_000` flows, `1_000` combined terminals per flow,
  `5_000` transitions per flow, `20_000` total transitions, `1_000` events per
  transition, `128`-character labels).

## Evidence limits

This helper is an internal, offline comparison of caller-provided graphs and
emission inventories inside `@ctr/evidence`. It does not inspect source code,
verify that normalization covered a full revision, execute an application, or
claim actual user behavior or analytics delivery. All diagnostics carry
`evidenceLevel: 'model_inferred'`, and the module is not wired into package
exports, sandbox wiring, live JourneyWise runtime execution, or UI.
