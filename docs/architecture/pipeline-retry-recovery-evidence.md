# PipelineGuard retry recovery evidence

`assessPipelineRetryRecoveryEvidence` identifies workflows whose latest
successful run attempt masks an earlier failed attempt in that same run. It
composes `projectPipelineRunHistory` with `assessPipelineAttemptCoverage` so
scope checks, input limits, deduplication, and attempt-ordinal gap detection
remain consistent.

## Failure conclusion set

The module uses the same failure conclusion set as
`pipeline-workflow-outcome-delta`:

- `failure`
- `timed_out`
- `startup_failure`

Other completed non-success outcomes (`cancelled`, `neutral`, `skipped`,
`action_required`, `stale`) are never counted as failures or confirmed
recovery.

## Per-run classification

For each run within each expected workflow, the module keeps the original
`state`, `conclusion`, `latestAttempt`, and workflow `status` unchanged, and
classifies `recoveryKind` as follows:

- `immediate_recovery`: history is not truncated, the latest attempt completed
  with `success`, at least one earlier attempt failed, and the latest failed
  attempt is immediately followed by the successful latest attempt with no
  missing ordinals or intervening attempts.
- `recovery_after_missing_history`: history is not truncated, the latest attempt
  completed with `success`, at least one earlier attempt failed, and one or more
  attempt ordinals are missing between the latest failed attempt and the
  successful latest attempt (`missingIntervalsBetween` reports those gaps).
- `recovery_after_non_failure`: history is not truncated, the latest attempt
  completed with `success`, at least one earlier attempt failed, no ordinals are
  missing between the latest failed attempt and the successful latest attempt,
  and one or more observed non-failure attempts occurred in between.
- `pending`: the latest observed attempt is not completed, kept separate from
  confirmed recovery even if earlier attempts failed and succeeded.
- `truncated`: the supplied history is marked `truncated: true`, kept separate
  from confirmed recovery.
- `failing_latest`: the latest completed attempt is itself a failure conclusion.
- `non_failure_latest`: the latest completed attempt is a non-success,
  non-failure conclusion (such as `cancelled` or `neutral`).
- `no_prior_failure`: the latest completed attempt is `success` with no earlier
  failed attempt observed.

Missing intervals between the latest failed attempt and the successful latest
attempt are computed by intersecting the coverage report's `missingIntervals`
with `(lastFailedAttemptNumber, recoveryAttemptNumber)`, so huge safe integer
ordinals are handled without iterating across missing ranges.

## Explicit non-goals

This internal module is not exported from the `@ctr/evidence` package entry
point. It does not change overall workflow conclusions, infer root causes, read
live GitHub Actions data, execute workflows, or upgrade recorded CI statuses
into reproduced evidence.
