# PipelineGuard pending rerun predecessor evidence

`classifyPendingPipelineRetries` distinguishes pending reruns after a failed
attempt from pending reruns after a successful (or other completed) attempt in
PipelineGuard run history.

## Boundaries and validation

The helper delegates directly to `projectPipelineRunHistory`, inheriting all of
its repository scope checks (`invalid_scope`), head SHA filtering
(`ignoredOtherHeadCount`), unrelated workflow filtering
(`ignoredUnrelatedWorkflowCount`), exact-duplicate counting
(`deduplicatedCount`), conflicting-duplicate rejection
(`conflicting_duplicate`), and size limits
(`PIPELINE_RUN_HISTORY_MAX_RECORDS`, `PIPELINE_RUN_HISTORY_MAX_WORKFLOWS`).

## Classification rules

Only runs whose latest observed attempt is not `completed` are included in
`pendingRuns`. Each pending run keeps `state: 'pending'` even when a prior
attempt succeeded.

For a pending run with `latestAttempt.attempt = N`, only ordinal `N - 1` is
inspected:

- `pending_after_failure`: ordinal `N - 1` is present, `completed`, and has
  conclusion `failure`.
- `pending_after_success`: ordinal `N - 1` is present, `completed`, and has
  conclusion `success`.
- `pending_after_other_conclusion`: ordinal `N - 1` is present, `completed`, and
  has another conclusion (`cancelled`, `skipped`, `timed_out`, `action_required`,
  `neutral`, `stale`, or `startup_failure`), preserved in
  `previousCompletedAttempt` and `previousConclusion`.
- `pending_without_predecessor`: `N === 1` (first attempt is pending).
- `pending_with_missing_predecessor`: `N > 1` and ordinal `N - 1` is absent.
  The helper never searches backward past a gap.
- `pending_with_non_completed_predecessor`: `N > 1`, ordinal `N - 1` is present,
  and its status is not `completed`. The helper never searches backward past it.

Truncated projections (`truncated: true`), absent expected workflows
(`status: 'incomplete'`), missing predecessors, and earlier ordinal gaps set
`historyIncomplete: true` on the affected run and `incompleteHistory: true` on
the report without erasing the classification of any observed predecessor.

## Ordering and counts

Workflows are ordered by `workflowId` ascending and pending runs within each
workflow by `runId` ascending. `counts` reports `totalPendingRuns` alongside the
six mutually exclusive classification buckets whose sum equals
`totalPendingRuns`. All returned objects and arrays are frozen.

## Evaluation corpus

`fixtures/evaluation/pipeline-retry-pending-evidence-v1.json` provides labeled
offline cases covering multiple runs in one workflow, interleaved attempts and
exact duplicates, stale heads, unrelated workflows, cancelled and other
completed predecessors, attempt gaps and non-completed predecessors, truncated
history, and conflicting duplicates.

## Explicit non-goals

This module is package-private and not exported from `@ctr/evidence`. It does
not poll GitHub Actions, make network requests, read raw logs, execute
workflows, or predict final run outcomes.
