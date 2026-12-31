# PipelineGuard mixed run and rerun rollup golden suite

`packages/evidence/test/pipeline-mixed-run-rollup.test.ts` is an offline golden
suite exercising `projectPipelineRunHistory` when one workflow label appears
across multiple separate Actions run IDs and multiple attempts of the same run.

## Rerun vs sibling run

- A **rerun** shares the same `runId` with a higher `attempt`. Only the highest
  observed attempt determines that run's `state`, `conclusion`, and
  `latestAttempt`; earlier attempts remain preserved in `attempts`.
- A **sibling run** shares the same `workflowId` with a different `runId`.
  Each run is projected independently, sorted by `runId` ascending, and none of
  them replaces or hides another.
- If an older run (`runId: 100`) is still pending while a newer sibling
  (`runId: 200`) is completed, both the workflow and the overall projection
  remain `pending`. Completing `runId: 100` on attempt 2 resolves its own
  `state` and `conclusion` from attempt 2 while keeping attempt 1 in `attempts`.

## Independent status checks

The golden cases assert per-run conclusions, per-workflow status, and overall
status independently across:

- a missing required workflow (observed workflow stays `completed`, missing
  workflow is `missing`, overall projection is `incomplete`),
- truncated history (`truncated: true` forces both workflow and overall status
  to `incomplete` while keeping observed runs visible),
- records from another head SHA (`ignoredOtherHeadCount`) and unrelated
  workflows (`ignoredUnrelatedWorkflowCount`), which are excluded before
  projection and cannot satisfy missing workflows or supply a higher attempt for
  a current-head `runId`.

## Order and duplicate stability

- Reversing `workflowIds` and `records` yields the exact same projection,
  selected attempts, statuses, and counters.
- Exact duplicate replays for the same `(runId, attempt)` increment only
  `deduplicatedCount`. Duplicate other-head or unrelated-workflow records are
  excluded before deduplication and increment only `ignoredOtherHeadCount` or
  `ignoredUnrelatedWorkflowCount`.
- Attributing the same `runId` to two different expected workflows throws
  `PipelineRunHistoryError('conflicting_duplicate')`, matching the existing
  projection contract.

## Why completed history alone cannot establish success

In `projectPipelineRunHistory`, `status: 'completed'` only records that the
input is not truncated, every expected workflow has at least one observed run,
and every observed run's latest attempt reached the `completed` lifecycle state.
It does not mean every run succeeded: a workflow with a `failure`, `cancelled`,
or `timed_out` conclusion still rolls up to `completed` history status. Callers
must inspect per-run conclusions separately and must not treat completed history
as proof of a passing build, a live Actions check, or reproduced evidence.

## Scope

This suite performs no GitHub Actions calls, does not modify
`projectPipelineRunHistory`, and does not change any evaluation floors.
