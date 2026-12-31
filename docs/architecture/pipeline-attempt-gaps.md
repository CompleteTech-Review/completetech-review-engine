# PipelineGuard attempt gap check

`projectPipelineRunHistory` identifies the latest observed attempt for each
scoped workflow and run. A latest `success` cannot by itself describe what
happened during skipped attempts. `checkPipelineAttemptGaps` is an internal,
bounded check over a `PipelineRunHistoryProjection` that reports observed
attempt coverage and compact missing attempt ranges without inferring failure or
recovery from absent rows.

## Per-run and per-workflow summary

- For each scoped `(workflowId, runId)`, the check retains the original
  `latestState`, `latestConclusion`, and `latestAttempt` separately from gap
  reporting.
- Observed attempts are sorted ascending and scanned once for adjacent jumps:
  - A missing prefix before the earliest observed attempt is reported as
    `leadingGap` (`1 .. firstObservedAttempt - 1`).
  - Missing ordinals strictly between two observed attempts are compacted into
    `interiorGaps` ranges (`startAttempt`, `endAttempt`, `missingCount`).
- `missingAttemptCount` is computed directly from
  `lastObservedAttempt - observedAttemptCount`, which stays exact as a safe
  integer without enumerating missing attempt numbers.
- Each run is classified independently, so two runs sharing the same attempt
  numbers do not mask or interfere with one another's gaps.

## Truncated inventory vs observed gap

The check keeps `projectionStatus` and `truncated` verbatim and classifies
workflows, runs, and the overall report into distinct states:

- `no_runs`: inventory is not truncated and no runs were observed.
- `contiguous`: inventory is not truncated and observed runs contain no gaps.
- `gap_observed`: inventory is not truncated and at least one run has a leading
  or interior gap.
- `truncated`: inventory is truncated and no gaps appear among the observed
  rows.
- `truncated_with_gaps`: inventory is truncated and gaps appear among the
  observed rows; truncation remains a possible explanation for missing rows.

When a non-truncated projection has one workflow with contiguous runs and
another expected workflow with no runs, the empty workflow reports `no_runs` and
the report retains `projectionStatus: 'incomplete'`.

## Bounds and validation

- Work is bounded by observed rows (`O(k log k)` per run to sort, `O(k)` to
  compact gap ranges). Huge sparse attempt ordinals (up to
  `Number.MAX_SAFE_INTEGER`) are never iterated element by element.
- Enforces `PIPELINE_RUN_HISTORY_MAX_WORKFLOWS` (64) and
  `PIPELINE_RUN_HISTORY_MAX_RECORDS` (500) before traversing oversized attempt
  arrays.
- Fails closed with `PipelineRunHistoryError` on malformed inputs, invalid
  scope, duplicate workflow IDs, reused run IDs, duplicate attempt numbers, or
  mismatched `latestAttempt`/`state`/`conclusion` fields.
- Returns deeply frozen summaries and arrays.

## Explicit non-goals

This module is internal to `packages/evidence/src/pipeline-attempt-gaps.ts` and
is not exported from the package entry point. It performs no Actions API
requests, reads no raw logs, executes no workflows, changes no publication
logic, and does not infer failure or recovery for missing attempt rows.
