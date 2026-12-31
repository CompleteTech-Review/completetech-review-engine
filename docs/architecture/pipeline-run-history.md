# PipelineGuard Actions run history projection

The PipelineGuard pack currently runs three static Tier 0 tools (`actionlint`,
`zizmor`, and `hadolint`). `projectPipelineRunHistory` adds a bounded, offline
projection over caller-authorized normalized Actions run history records for a
single repository and head SHA.

## Scope and boundaries

- The caller supplies the trusted `scope` (`repositoryId` and lowercase 40-char
  `headSha`), the expected `workflowIds`, normalized run attempt records, and an
  optional `truncated` flag.
- Records from another repository fail closed with `invalid_scope`.
- Records from another head SHA in the same repository are excluded and counted
  in `ignoredOtherHeadCount` so they cannot supply current evidence.
- Records for workflows outside `workflowIds` are excluded and counted in
  `ignoredUnrelatedWorkflowCount`.
- Bounds are enforced (`PIPELINE_RUN_HISTORY_MAX_WORKFLOWS = 64`,
  `PIPELINE_RUN_HISTORY_MAX_RECORDS = 500`, workflow ID length `<= 256`, no
  control characters or lone surrogates).
- The direct input path reads repository ID and head SHA once when parsing each
  scope, then captures one bounded row of scalar values for each record. Validation,
  stale-head and workflow filtering, duplicate detection, grouping, and latest-attempt
  selection all use that same captured row. Caller-provided records should therefore
  be treated as input snapshots; changing getters cannot revise a value after it has
  been validated.

## Attempts, retries, and duplicates

- Attempts within each run are sorted by `attempt` ascending regardless of input
  order. Earlier attempts remain attributable in `attempts`, and `latestAttempt`
  identifies the highest observed attempt per run.
- A run's `state` is `pending` whenever its `latestAttempt` is not `completed`,
  even if an earlier attempt completed successfully.
- Exact duplicate replays for the same `(runId, attempt)` are idempotent and
  counted in `deduplicatedCount`.
- Contradictory duplicates (different `status` or `conclusion` for the same
  `(runId, attempt)`, or a `runId` reused across workflows) throw
  `PipelineRunHistoryError('conflicting_duplicate')`.

## Status states

- `missing`: input is not truncated and no expected workflow has observed runs.
- `incomplete`: input is marked `truncated: true`, or some expected workflows
  have runs while others have none.
- `pending`: input is not truncated, every expected workflow has at least one
  run, and at least one run's latest observed attempt is not completed.
- `completed`: input is not truncated, every expected workflow has at least one
  run, and every run's latest observed attempt is completed.

## Explicit non-goals

This internal module is not exported from the package entry point. It performs
no network reads, does not read raw logs, does not execute workflows, does not
publish results, and does not upgrade recorded run status into reproduced
evidence.
