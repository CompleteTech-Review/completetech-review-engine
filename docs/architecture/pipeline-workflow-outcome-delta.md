# PipelineGuard workflow outcome delta

`projectPipelineWorkflowOutcomeDelta` compares two offline GitHub Actions run
history projections produced independently by `projectPipelineRunHistory` for
two supplied heads of the same repository and expected workflow inventory.

## Scope and boundaries

- Each side (`baseline` and `current`) supplies its own `scope`
  (`repositoryId` and lowercase 40-char `headSha`), normalized run attempt
  records, and optional `truncated` flag.
- Both sides share the same expected `workflowIds` and must belong to the same
  `repositoryId`; mismatches fail closed with
  `PipelineRunHistoryError('invalid_scope')`.
- Stale records from another `headSha` are excluded independently on each side
  and counted in `baselineIgnoredOtherHeadCount` and
  `currentIgnoredOtherHeadCount`.

## Outcome rules

- Within each run, `projectPipelineRunHistory` resolves retries to the run's
  `latestAttempt`. A successful retry supersedes an earlier failure in that same
  run.
- Distinct runs for the same workflow are retained independently even when
  another run succeeds. Numeric `runId` values are never used to order unrelated
  runs chronologically or to let one run supersede another.
- A side is considered `allSuccess` only when it is not truncated (`status ===
'completed'`), has at least one run for the workflow, and every run's latest
  attempt completed with exact conclusion `'success'`.
- Failure conclusions are `'failure'`, `'timed_out'`, and `'startup_failure'`.
- Cancellations, skips, `'neutral'`, `'stale'`, `'action_required'`, pending
  work, and truncated (`incomplete`) observations are kept distinct from
  `'success'`.
- A workflow is reported in `newlyFailingWorkflows` when `baseline` is strictly
  `allSuccess` and `current` has at least one run whose latest attempt is a
  failure conclusion. Each report includes the workflow ID, baseline run
  evidence, contributing failure run and attempt identities with exact
  conclusions, and flags for pending, non-success, or truncated current state.
- If `baseline` is truncated (`incomplete`), `newlyFailingWorkflows` is withheld
  because missing pages could conceal an earlier failure. If `current` is
  truncated, observed failures remain visible with `currentTruncated: true`,
  while incomplete non-failing observations remain distinct from success.

## Explicit non-goals

This internal static-review module is not exported from the package entry
point. It performs no GitHub Actions reads, executes no workflows, reads no raw
logs, and makes no reproduction claims.
