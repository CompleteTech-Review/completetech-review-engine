# Workflow outcome delta replay

`fixtures/evaluation/workflow-outcome-replay-v1/corpus.json` is a synthetic,
offline fixture that exercises `projectPipelineWorkflowOutcomeDelta` from
`packages/evidence/src/pipeline-workflow-outcome-delta.ts` against labeled
before/after Actions run histories. No GitHub API calls, collection, or live
Actions runs occur during replay.

## Coverage

Each case pairs a defect head with a corrected head against the same baseline
head and expected workflow inventory:

- `mixed-outcome-pair`: combines four workflows on a single head:
  - `.github/workflows/ci.yml`: baseline passes after a successful retry (run
    100 attempt 1 `failure`, attempt 2 `success`); the defect head mixes a
    successful retry (run 200 attempt 1 `failure`, attempt 2 `success`) with a
    separate failed run (run 201 attempt 1 `failure`) -> `newly_failing`. The
    corrected head passes both runs -> `all_success`.
  - `.github/workflows/recover.yml`: baseline `failure`, defect and corrected
    `success` -> `recovered_to_success`.
  - `.github/workflows/unchanged.yml`: baseline, defect, and corrected all
    `failure` -> `still_failing`.
  - `.github/workflows/pending.yml`: baseline `success`, defect `in_progress`
    -> `pending`; corrected `success` -> `all_success`.
- `incomplete-current-pair`: complete baseline with a truncated current head.
  `.github/workflows/ci.yml` keeps its observed `timed_out` retry (run 500
  attempt 2) visible as `newly_failing` with `currentTruncated: true`, while
  `.github/workflows/deploy.yml` reports `incomplete` rather than `all_success`.
  The corrected head is complete and passes both workflows.
- `incomplete-baseline-pair`: truncated baseline with a complete current head.
  Because baseline completeness is unproven, `newlyObservedFailure` is `false`
  and `newlyFailingWorkflows` is empty even when current has a `failure`
  (`still_failing` outcome, `baselineStatus: 'incomplete'`).

## Scoring and results

The replay asserts the complete workflow status inventory for every defect and
corrected head and scores `newlyFailingWorkflows` one-to-one using
`(workflowId, runId, attempt, conclusion)`:

- 2 labeled newly failing entries across the corpus (1 in
  `mixed-outcome-pair/defect`, 1 in `incomplete-current-pair/defect`).
- 2 observed, 2 true positives, 0 extras, 0 misses: precision `1.0`, recall
  `1.0`.
- Attribution check: replacing the failure label on run 201 with the
  successful retry's earlier failed attempt (run 200 attempt 1 `failure`) keeps
  the total count equal (1 vs 1) but loses the match (`truePositives: 0`,
  `extras: 1`, `misses: 1`, precision `0`, recall `0`).
- Order independence: reversing `workflowIds` and record arrays produces the
  same projection for every defect and corrected head.

## Out of scope

These measurements are descriptive and do not select or record a per-agent
evaluation floor, run live GitHub Actions collection, or exercise pagination
boundaries. Floor selection and live evaluation remain outside this replay.
