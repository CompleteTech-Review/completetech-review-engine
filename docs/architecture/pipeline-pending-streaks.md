# PipelineGuard pending workflow streaks

`summarizePipelinePendingStreaks` tracks expected workflows that remain pending
across an ordered sequence of distinct review heads supplied offline by the
caller.

## Scope and boundaries

- Accepts a non-empty, caller-ordered array of `PipelineRunHistoryRequest`
  values bounded by `PIPELINE_PENDING_STREAKS_MAX_HEADS` (`32`).
- Reuses `projectPipelineRunHistory` on each head so per-head validation,
  retry resolution, duplicate handling, other-head filtering, and per-head
  size bounds (`PIPELINE_RUN_HISTORY_MAX_WORKFLOWS = 64`,
  `PIPELINE_RUN_HISTORY_MAX_RECORDS = 500`) remain in one place. Across all
  heads, total records are bounded at `32 * 500 = 16,000`.
- All heads must belong to the same `repositoryId` and carry the same set of
  expected `workflowIds` (order of `workflowIds` within a request does not
  matter because `projectPipelineRunHistory` sorts them canonically).
- Repeated `headSha` values or mixed repositories fail closed with
  `PipelineRunHistoryError('invalid_scope')`.
- Empty input, non-array input, or mismatched workflow inventories fail closed
  with `PipelineRunHistoryError('invalid_input')`.
- Exceeding `PIPELINE_PENDING_STREAKS_MAX_HEADS` fails closed with
  `PipelineRunHistoryError('size_limit')`.

## Streak rules

- Caller head order is preserved verbatim in `headShas`, per-workflow
  `observations`, and streak `witnesses`.
- Each head observation per workflow is classified as:
  - `pending`: not truncated, at least one run exists, and at least one run's
    latest attempt is not `completed`.
  - `completed`: not truncated, at least one run exists, and every run's latest
    attempt is `completed` (including reruns that finish within the head).
  - `missing`: not truncated and zero runs were observed for the workflow.
  - `uncertain`: the head projection is marked `truncated: true`.
- A maximal consecutive stretch of two or more `pending` heads for a workflow is
  emitted as a `PipelinePendingStreak` containing its start/end head indices and
  SHAs, `headCount`, and per-head witnesses with sorted `pendingRunIds`.
- Single-head pending observations do not produce a streak.
- A `completed`, `missing`, or `uncertain` (truncated) observation breaks an
  active stretch and does not extend or merge stretches across it.
- Truncated heads retain any observed `pendingRunIds` on their `uncertain`
  observation and are listed in `uncertainHeadShas` so callers see that
  continuity was broken by incomplete evidence rather than completion.
- Other-head records, unrelated workflows, and exact duplicate replays are
  filtered per head by `projectPipelineRunHistory` and summed into
  `totalIgnoredOtherHeadCount`, `totalIgnoredUnrelatedWorkflowCount`, and
  `totalDeduplicatedCount`.

## Limitations and non-goals

- This internal static-review module is not exported from the package entry
  point.
- It performs no GitHub or service queries, executes no workflows, and reads no
  raw logs.
- It makes no timeout assumptions and produces no check, merge, or approval
  decisions.
- Head order is trusted as supplied by the caller; the helper does not infer
  git ancestry or timestamps.
