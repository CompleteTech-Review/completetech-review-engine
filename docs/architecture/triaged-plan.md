# Triaged plan assembly

`buildTriagedPlan` composes `buildPlanHierarchy`, `calculatePlanTriage`, and `checkPlanCoverage` into a single offline proposal check. It validates the cross-stage joins by stable keys without modifying inputs, approving drafts, persisting state, scheduling dates, or performing GitHub operations.

## Joins and identity translation

- **Hierarchy to triage:** Every proposed issue emitted by `buildPlanHierarchy` (including the program scope issue, epics, features, and tasks) must have exactly one triage entry keyed by its `issue:<id>` identity. Duplicate, missing, blank, and unknown triage keys are rejected before returning, and `calculatePlanTriage` enforces field, blocker, safe-integer duration, and acyclic graph invariants.
- **Hierarchy tasks to coverage tasks:** The caller provides explicit `taskMappings` translating each `issue:<id>` task identity to a `TASK-01`..`TASK-999` coverage key. Only issues with level `task` may be mapped; references to `program`, `epic`, or `feature` issues are rejected. Missing, duplicate, ambiguous (two hierarchy tasks mapped to the same coverage key), orphan, and malformed mappings are rejected.
- **Coverage entries:** `coverageTasks` must contain exactly one entry for every mapped coverage task key. Duplicate, missing, untranslated, and absent-task entries are rejected so a requirement attached to a nonexistent task cannot appear covered.

## Returned diagnostics

On valid joins, `buildTriagedPlan` returns:

- `hierarchy`: milestones and parent-first depth-first issues from `buildPlanHierarchy`.
- `triage`: triage entries ordered by `issue:<id>` from `calculatePlanTriage`.
- `criticalPath`: complete longest path or `incomplete` with `missingDurations` retained.
- `taskMappings`: explicit `issueKey` to `taskKey` pairs sorted by `issueKey`.
- `coverage`: full coverage diagnostics from `checkPlanCoverage`, retaining uncovered decided requirements, untraced tasks, specialist operational needs, and `eligibleForApproval`.

All outputs are deterministic and independent of input order. This helper verifies offline structural consistency only; it does not integrate generated proposals into the planner runtime, approve drafts, assign dates, or create GitHub objects.
