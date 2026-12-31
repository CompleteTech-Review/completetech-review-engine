# PipelineGuard repeated outcome reversals

`analyzePipelineRepeatedOutcomeReversals` adds a bounded, offline analysis over
the normalized `PipelineRunHistoryProjection` produced by
`projectPipelineRunHistory`. It records when a single run alternates direction
between explicit `failure` and `success` conclusions across adjacent numbered
completed attempts.

## Detection rules

- Only attempts with `status: 'completed'` and an explicit conclusion of
  `'success'` or `'failure'` participate in transitions.
- Transitions are formed only between adjacent attempt numbers
  (`current.attempt === previous.attempt + 1`).
- Repeated equal outcomes (`failure` followed by `failure`, or `success`
  followed by `success`) advance the attempt cursor without adding a transition
  or breaking the preceding transition direction.
- Any non-explicit attempt (`pending`, `queued`, `in_progress`, `waiting`,
  `requested`, `skipped`, `cancelled`, `timed_out`, `action_required`,
  `neutral`, `stale`, or `startup_failure`) or missing attempt number resets
  the sequence so separate segments are never connected.
- When a transition's direction (`failure_to_success` or `success_to_failure`)
  differs from the previous active transition in the same contiguous segment,
  a reversal is emitted with `workflowId`, `runId`, `firstTransition`, and
  `secondTransition` (each containing exact `fromAttempt`, `toAttempt`,
  `fromConclusion`, `toConclusion`, and `direction`).
- If the history projection is marked `truncated: true` (or a workflow has
  `status: 'incomplete'`), no reversals are emitted for that incomplete
  inventory and the report returns `status: 'incomplete'`.

## Bounds and validation

- Enforces `PIPELINE_RUN_HISTORY_MAX_WORKFLOWS` and
  `PIPELINE_RUN_HISTORY_MAX_RECORDS` (total attempts across all workflows and
  runs).
- Rejects malformed scopes, workflow IDs, status/conclusion pairings, duplicate
  workflow IDs, duplicate run IDs, and duplicate attempt numbers with
  `PipelineRepeatedOutcomeReversalError`.
- Returns deeply frozen report objects and preserves every run's projected
  `state` and `conclusion` unchanged.

## Offline evidence limits

This internal module is not exported from the package entry point. It consumes
caller-supplied normalized history offline and does not fetch GitHub Actions
data, read logs, execute workflows, publish results, or infer root causes or
flakiness from observed outcome reversals. It also cannot establish whether
tests, drills, or load tests actually executed beyond what the caller supplies.
