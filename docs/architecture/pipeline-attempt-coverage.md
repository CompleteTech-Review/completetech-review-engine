# PipelineGuard Actions attempt coverage

`assessPipelineAttemptCoverage` consumes a `PipelineRunHistoryProjection` produced
by `projectPipelineRunHistory` (or `readPipelineRunHistoryPages`) and makes gaps in
the supplied attempt ordinals explicit before interpreting reruns.

## Why incomplete history cannot demonstrate recovery

A rerun whose latest observed attempt completed with `success` does not prove a
clean recovery from prior failures when earlier attempt ordinals are missing or
history is truncated:

- Missing prefix attempts (for example, history starting at attempt `3`) hide how
  many times the run executed and whether earlier attempts failed, timed out, or
  were cancelled.
- Interior gaps (for example, observing attempts `1`, `3`, and `6` only) hide
  intermediate outcomes between the observed records.
- Truncated pagination, absent expected workflows, and pending latest attempts
  independently prevent concluding that all required CI checks finished cleanly.

This module never synthesizes or assigns an outcome to a missing attempt, and it
never overrides the run's `state`, `conclusion`, or `latestAttempt`.

## Interval computation

For each run, `assessPipelineAttemptCoverage` sorts the observed attempt ordinals
ascending (rejecting duplicates and non-positive/unsafe integers) and walks only
the sorted observations in `O(k log k)` time. It emits inclusive closed intervals
`{ start, end }` for every skipped range starting from ordinal `1`, without ever
iterating up to the largest attempt number. Huge safe integers (including
`Number.MAX_SAFE_INTEGER`) are handled directly without memory or loop blowup.

## Independent visibility flags

The report exposes each condition separately so none masks another:

- `truncated`: copied from the projection's `truncated` flag.
- `hasAbsentWorkflows` (and per-workflow `absent`): true when an expected workflow
  has zero observed runs on the scoped head.
- `hasPendingLatestAttempt` (and per-workflow `hasPendingRun`): true when at least
  one observed run's latest attempt is not `completed`.
- `hasAttemptGaps` (and per-workflow/per-run `hasAttemptGaps`): true when at least
  one observed run has at least one missing ordinal interval.

For example, when `truncated` is `true`, `projectPipelineRunHistory` reports
`status: 'incomplete'` on every workflow; `assessPipelineAttemptCoverage` keeps
`absent`, `hasPendingRun`, and `hasAttemptGaps` visible alongside `truncated`.

## Explicit non-goals

This internal module is not exported from the `@ctr/evidence` package entry point.
It makes no GitHub or network calls, reads no raw logs, executes no workflows, and
does not upgrade recorded CI statuses into reproduced evidence.
