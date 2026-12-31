# Recorded metric reconciliation

`packages/evaluation/test/recorded-metric-reconciliation.test.ts` checks that actual
`replayRecordedEvaluation` results survive the full offline reporting path through
`groupedReceiptReport` and `combinedPresetMetricsReport` without storage, provider
calls, or target selection.

## What is exercised

- **Synthetic recorded corpora**:
  - `reconciliation-main` (4 cases): one caught blocking defect (`caught-blocker`),
    one clean advisory (`clean-advisory`, non-blocking summary-only finding on a clean
    case), one false block (`false-block`, blocking finding on a clean case), and one
    missed defect (`missed-defect`, expected finding not emitted).
  - `reconciliation-missed-only` (1 case): zero actual findings and zero clean cases,
    producing `precision: null`, `blockingPrecision: null`, `falseBlockRate: null`,
    `recall: 0`, and `inlineCommentsPerPr: 0`.
  - `reconciliation-clean-only` (2 cases): zero expected and zero actual findings,
    producing `precision: null`, `recall: null`, `blockingPrecision: null`,
    `falseBlockRate: 0`, and `inlineCommentsPerPr: 0`.
- **Hand-calculated quality metrics**: for `reconciliation-main`, the expected counts
  and ratios are `truePositives: 1`, `falsePositives: 2`, `falseNegatives: 1`,
  `precision: 1 / 3`, `recall: 1 / 2`, `blockingTruePositives: 1`,
  `blockingFalsePositives: 1`, `blockingPrecision: 1 / 2`, `cleanCases: 2`,
  `falseBlocks: 1`, `falseBlockRate: 1 / 2`, and `inlineCommentsPerPr: 0.5`.
- **Direct replay-to-receipt handoff**: `runMockReview` and
  `composeConsolidatedReview` (with snapshot-bound `DiffPositionContext`) produce
  recorded outputs scored by `replayRecordedEvaluation`. Results are wrapped directly
  in valid synthetic `EvaluationReceipt` objects with canonical `evidenceDigest`
  values; `openEvaluationStore` and PostgreSQL are not used.
- **Independent spend, mapping, and publication fixtures**: `combinedPresetMetricsReport`
  receives independent pull-request mappings, actual spend observations (including
  measured zero), admissions, and verified publications. Quality counts and ratios
  match `groupedReceiptReport` and an empty-evidence `combinedPresetMetricsReport`
  exactly.
- **Replay, incomplete runs, model version, and row shuffling**:
  - A duplicate `replayed: true` receipt does not inflate `completedRuns`,
    `completedCases`, or quality metrics.
  - A `failed` receipt with `outcome.metrics: null` is reported in `incompleteRuns`
    without changing completed counts or metrics; a `cancelled`-only group keeps
    `metrics: null`.
  - Repeating the 4-case corpus under a changed `modelVersion` (`2`) produces a
    separate group with distinct `configurationDigests`, cost, and latency evidence.
  - Rotating and reversing all input arrays produces identical grouped and combined
    reports.

## Focused offline command

Run the single Vitest file with one worker (from the repository root):

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/recorded-metric-reconciliation.test.ts
```

## Limits of the evidence

- **Synthetic fixtures only**: all diffs, expectations, spend observations,
  admissions, and verified publications are synthetic. This does not establish
  production precision, recall, blocking precision, cost, or latency.
- **No storage or authentication**: receipt wrapping is done in memory and bypasses
  `openEvaluationStore`, PostgreSQL persistence, migrations, row-level security, and
  lease fencing. Caller-supplied cost and publication fixtures are not authenticated.
- **No live providers or GitHub publication**: only the local `mock-reviewer`
  heuristic pipeline runs. No model provider, network call, webhook, or GitHub API
  publication is executed.
- **No threshold or baseline sign-off**: this offline reconciliation test does not
  authorize an M1 baseline, quality floor, or live replay route. Those remain owner
  decisions.
