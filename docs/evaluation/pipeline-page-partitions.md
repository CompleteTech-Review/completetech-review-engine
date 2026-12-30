# PipelineGuard page partition evaluation v1

This evaluation compares `readPipelineRunHistoryPages` against independently
labelled expected projections for the same normalized history split at every
possible contiguous page boundary.

## Fixture corpus

Versioned fixtures live under `fixtures/evaluation/pipeline-page-partitions-v1/`:

- `complete-inventory.json` (7 records, `2^6 = 64` partitions): covers two
  workflows (`.github/workflows/ci.yml` and `.github/workflows/deploy.yml`),
  multiple runs (`1001`, `1002`, `2001`, `2002`), a seemingly green prefix
  (`ci.yml` run `1001` attempt `1` `success` and `deploy.yml` run `2001` attempt
  `1` `success`), identical duplicate records across pages, separated retry
  attempts for run `1001` (attempt `1` `success`, attempt `2` `failure`), and an
  older completed run (`2001`) alongside a newer pending run (`2002`).
- `interrupted-after-green-prefix.json`: uses the same record sequence and
  interrupts the reader immediately after the seemingly green 2-record prefix
  across every prefix partition (`[2,5]` and `[1,1,5]`), verifying the result
  remains `status: 'incomplete'` with `truncated: true` and cannot be reported
  as completed history.
- `conflicting-duplicate-last-page.json` (4 records, `2^3 = 8` partitions):
  places a contradictory duplicate of run `1001` attempt `1` (`failure` instead
  of `success`) on the final record and checks that every partition rejects with
  `PipelineRunHistoryError('conflicting_duplicate')`.

The test also checks explicit overlapping sliding-window pages over
`complete-inventory.json` (window sizes 3 and 4 with step 2), confirming exact
per-workflow states, aggregate state, run identities, and retained conclusions
with the expected increase in `deduplicatedCount`.

## Local oracle and scoring

Each fixture stores its expected outcome independently of
`readPipelineRunHistoryPages` and `projectPipelineRunHistory`. The test scores
exact per-workflow equality (`workflowId`, `status`, and per-run `runId`,
`state`, `conclusion`, and `attempts`) alongside aggregate `status`,
`truncated`, `deduplicatedCount`, `ignoredOtherHeadCount`, and
`ignoredUnrelatedWorkflowCount`. Mismatches are reported by case, partition, and
field. A perturbation test confirms that altering a workflow state or retained
conclusion produces a mismatch and drops the exact match count.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-page-partitions.test.ts --maxWorkers=1
```

## Coverage limits

- This is a deterministic offline evaluation over small synthetic normalized
  record sequences. It does not call GitHub Actions, read raw logs, run
  workflows, or test network pagination.
- Exhaustive boundary enumeration covers every contiguous partition for the
  fixture lengths above; it does not enumerate arbitrary record reorderings,
  records from other heads or unrelated workflows, the 100-page budget, or the
  500-record size limit.
- It does not establish a real-world precision/recall metric, an owner-approved
  per-agent evaluation floor, or a regression gate in
  `completetech-review-evals`.
- Production readers (`pipeline-history-pages.ts`, `pipeline-run-history.ts`),
  attempt policy, and release floors are unchanged.
