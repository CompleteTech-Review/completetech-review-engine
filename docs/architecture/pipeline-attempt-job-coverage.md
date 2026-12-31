# PipelineGuard attempt job coverage

`projectPipelineAttemptJobCoverage` connects `projectPipelineRunHistory` with
caller-normalized job inventories and independently supplied expected job sets
for each run's latest attempt.

This module is internal to `@ctr/evidence` and is not exported from the package
entry point. It does not infer expectations from workflow YAML, read raw logs,
make network calls, or call GitHub Actions.

## Semantics

- **Latest attempt selection:** Delegates to `projectPipelineRunHistory` to
  determine each run's `latestAttempt` under the trusted repository and head
  scope.
- **No cross-attempt borrowing:** Job inventories for older attempts are ignored
  and counted in `ignoredOlderAttemptInventoryCount` and
  `ignoredOlderAttemptJobCount`. They never fill a gap in the latest attempt.
- **Scoped reruns:** Expectations are keyed by exact `(workflowId, runId,
attempt)` with `rerunScope: 'full' | 'scoped'` (default `'full'`). An
  explicitly scoped rerun only expects the listed job subset for that attempt.
- **Absent vs unobserved jobs:**
  - `absentJobs`: expected jobs missing from a `complete: true` inventory for
    the exact latest attempt.
  - `unobservedJobs`: expected jobs missing when the latest attempt inventory is
    partial (`complete: false`) or missing.
  - `unexpectedJobs`: observed jobs in the latest attempt inventory that were
    not present in the expected set.
- **Status values:**
  - `missing`: no runs matched the expected workflows.
  - `missing_expectation`: a run's latest attempt has no supplied expected job
    set.
  - `incomplete`: run history was truncated, some expected workflows have no
    runs, or a latest attempt inventory is partial or missing.
  - `absent_jobs`: at least one expected job is absent from a complete latest
    attempt inventory.
  - `pending`: all expected jobs are present in complete inventories, and the
    run or at least one observed job is not yet completed.
  - `covered`: complete inventories match all expected jobs and every run and
    observed job is completed.
- **Scope and duplicate checks:** Cross-repository inventories or jobs fail
  closed with `invalid_scope`, as do jobs whose `workflowId`, `runId`, or
  `attempt` does not match their enclosing inventory. Stale-head inventories and
  jobs are ignored and counted. Identical duplicate job records are deduplicated;
  contradictory duplicates throw `conflicting_duplicate`.

## Synthetic corpus and replay

The synthetic evaluation corpus lives at
`fixtures/evaluation/pipeline-attempt-job-coverage-v1/corpus.json` and covers:

- reused job names across workflows,
- matrix variants with absent vs unobserved gaps,
- stale head runs, inventories, and jobs,
- pending reruns where attempt 1 cannot fill attempt 2,
- pending complete inventories,
- clean explicitly scoped reruns, and
- clean full reruns with an unexpected extra job.

Replay command (single Vitest worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-attempt-job-coverage.test.ts --maxWorkers 1
```

## Fixture scores vs production floors

The corpus replay scores exact `(workflowId, runId, attempt, jobId,
classification)` labels on deterministic offline fixtures (precision `1`, recall
`1` across 18 labels). Those scores verify the projection contract only; they
are **not** a production evaluation floor for PipelineGuard (`#429`) and do not
prove live GitHub Actions integration (`#428`). Production floors must be
measured in `completetech-review-evals` against approved real-world cases and
live or recorded Tier 0 evidence once owner prerequisites are in place.
