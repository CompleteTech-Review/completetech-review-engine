# Pipeline workflow inventory corpus

`fixtures/evaluation/pipeline-workflow-inventory-corpus-v1/corpus.json` is a
synthetic, offline fixture for `projectPipelineRunHistory`. All six cases replay
the same fixed list of normalized observed run records for a single repository
and head SHA against independently authored expected workflow inventories. No
GitHub requests, production code changes, external evals, or quality floors are
included.

## Fixed observed runs

The shared `observedRecords` array contains eight rows across repository `84`:

- `.github/workflows/build.yml` on the target head: run `3001` attempt `1`
  (`completed` / `success`), attempt `2` (`completed` / `failure`), and an exact
  duplicate of attempt `2` (so completed execution is distinct from a
  successful conclusion and deduplication is exercised).
- `.github/workflows/lint.yml` on the target head: run `3002` attempt `1`
  (`completed` / `success`).
- `.github/workflows/security.yml` on the target head: run `3003` attempt `1`
  (`completed` / `success`) and attempt `2` (`in_progress` / `null`).
- `.github/workflows/deploy.yml` on another head only: run `3901` attempt `1`
  (`completed` / `success`).
- `.github/workflows/nightly.yml` on the target head: run `3902` attempt `1`
  (`completed` / `skipped`), kept outside every expected inventory so the
  unrelated-workflow counter remains verifiable after expansion.

## Status precedence coverage

| Case                                    | `truncated` | Overall status | Workflow statuses                                                                                                               | Ignored (`otherHead` / `unrelated`) | Dedup |
| --------------------------------------- | ----------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ----- |
| `complete-subset`                       | `false`     | `completed`    | `build.yml`: `completed`, `lint.yml`: `completed`                                                                               | `1` / `3`                           | `1`   |
| `with-unobserved-workflow`              | `false`     | `incomplete`   | `build.yml`: `completed`, `lint.yml`: `completed`, `release.yml`: `missing`                                                     | `1` / `3`                           | `1`   |
| `with-pending-and-other-head`           | `false`     | `incomplete`   | `build.yml`: `completed`, `deploy.yml`: `missing`, `lint.yml`: `completed`, `release.yml`: `missing`, `security.yml`: `pending` | `1` / `1`                           | `1`   |
| `truncated-with-pending-and-other-head` | `true`      | `incomplete`   | all 5 workflows: `incomplete`                                                                                                   | `1` / `1`                           | `1`   |
| `pending-without-missing`               | `false`     | `pending`      | `build.yml`: `completed`, `lint.yml`: `completed`, `security.yml`: `pending`                                                    | `1` / `1`                           | `1`   |
| `only-missing-workflows`                | `false`     | `missing`      | `deploy.yml`: `missing`, `release.yml`: `missing`                                                                               | `1` / `7`                           | `0`   |

When `security.yml` is added to `workflowIds`, its two rows move out of
`ignoredUnrelatedWorkflowCount` (dropping from `3` to `1`) and appear with both
retained attempt identities (`1`: `completed`/`success`, `2`:
`in_progress`/`null`). When `deploy.yml` is added, its other-head run stays in
`ignoredOtherHeadCount` (`1`), leaving `deploy.yml` `missing` on the target
head. When `truncated` is `true`, `incomplete` overrides `missing`, `pending`,
and `completed` at both the workflow and overall levels while preserving
observed run and attempt identities.

## Scorer and results

`packages/evidence/test/pipeline-workflow-inventory-corpus.test.ts` matches
complete workflow identities (`workflowId`, `status`, and every run's `runId`,
`state`, `conclusion`, `latestAttempt`, and `attempts`) one to one so duplicate
observations cannot satisfy a label twice. Reversing `workflowIds` and input
records yields an identical projection. Corrupting `.github/workflows/build.yml`
run `3001` from `failure` to `success` produces one extra and one miss.

Local inventory accuracy is reported separately from unavailable cases:

- **Workflow inventory labels:** 20 expected, 20 observed, 20 true positives,
  0 extras, 0 misses — local precision `1.0`, local recall `1.0`.
- **Unavailable entries (reported separately):** 11 entries across 5 cases:
  - `with-unobserved-workflow`: 1 (`release.yml`: `no-runs-on-head`)
  - `with-pending-and-other-head`: 3 (`deploy.yml`: `other-head-only`,
    `release.yml`: `no-runs-on-head`, `security.yml` run `3003`:
    `latest-attempt-pending`)
  - `truncated-with-pending-and-other-head`: 4
    (`whole-history-completion-unproven`, plus the 3 entries above)
  - `pending-without-missing`: 1 (`security.yml` run `3003`:
    `latest-attempt-pending`)
  - `only-missing-workflows`: 2 (`deploy.yml`: `other-head-only`,
    `release.yml`: `no-runs-on-head`)

## Limits

These precision and recall values are local, descriptive measurements on a
synthetic offline fixture. They set no quality floor, do not exercise live
GitHub APIs or pagination, and do not update `completetech-review-evals`.
