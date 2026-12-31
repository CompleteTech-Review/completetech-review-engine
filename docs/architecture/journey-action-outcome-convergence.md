# Journey action outcome convergence

`compareJourneyActionOutcomeConvergence` compares two caller-normalized snapshots of
declared action outcome maps entirely in memory. Each action declaration is identified
by `(flowId, stateId, actionId)` so flows that reuse state and action IDs remain
isolated. For each retained action present in both snapshots, the helper compares
outcomes declared on both sides.

When two outcomes previously landed in distinct explicit UI states and now land in the
same explicit UI state, the helper emits an `outcome-convergence` diagnostic containing
both outcome names, both previous destination states, the common target state and the
optional caller-supplied source location (preferring `after.source` over
`before.source`). When three or more outcomes collapse into a single state, every
newly merged unordered pair is reported in sorted deterministic order. Pre-existing
convergence (outcomes that already shared a destination in `before`) is ignored.
Actions missing from `after` are skipped because action removal is outside the scope
of this check. The diagnostic name is neutral and does not presume that convergence is
a defect.

## Input assumptions and limits

- The caller supplies normalized labels, explicit outcome-to-destination maps, optional
  relative source locations and truthful `complete` flags.
- Each snapshot is bounded to 5,000 action declarations, each action to 64 outcomes,
  each label to 128 characters and each source path to 512 characters.
- Labels are compared exactly, including case; surrounding whitespace and control
  characters are rejected. Duplicate `(flowId, stateId, actionId)` declarations in a
  snapshot are rejected. Source paths must be relative POSIX paths without `..`
  segments, and lines must be positive safe integers.
- Both snapshots are validated even when incomplete so malformed or oversized inputs
  fail consistently with generic bounded errors.
- If either snapshot has `complete: false`, the result is `inconclusive` with reason
  `incomplete-snapshot` and no convergences are reported.
- If a retained outcome has destination kind `ambiguous` on either side, that outcome
  produces an `inconclusive` diagnostic with reason `ambiguous-destination` and the
  overall result status is `inconclusive`; runtime behavior is never inferred.
- All results are deterministic, do not mutate inputs and are capped at
  `model_inferred`. The helper does not inspect UI code, execute tools or browsers,
  publish shared package exports, modify policy or claim CI evidence.
