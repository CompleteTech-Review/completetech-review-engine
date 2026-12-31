# Preset metric reduction parity

`packages/evaluation/test/preset-metric-reduction-parity.test.ts` checks
`combinedPresetMetricsReport` against a hand-counted set of valid recorded
evaluation receipts where averaging per-run percentages gives the wrong answer.

## Fixture design

All receipts use `evaluationDocumentDigest` and `aggregateEvaluationScores` to
satisfy the existing receipt binding, evidence digest, and configuration digest
validation rules. The fixture creates five distinct groups:

| Group | Corpus         | Model version | Runs                       | What it exercises                                                                          |
| ----- | -------------- | ------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| A     | `corpus-alpha` | `1.0.0`       | 3 completed, 2 incomplete  | Unequal prediction, clean-case, and labelled-positive counts across runs sharing a config  |
| B     | `corpus-alpha` | `2.0.0`       | 1 completed                | Second model version with matching case label (`a1-pos`)                                   |
| C     | `corpus-beta`  | `1.0.0`       | 1 completed                | Different corpus with matching label (`a1-pos`); null precision, blocking, and false-block |
| D     | `corpus-gamma` | `1.0.0`       | 1 completed                | Different corpus with matching label (`a2-clean-ok-1`); zero false-block, null others      |
| E     | `corpus-alpha` | `3.0.0`       | 1 incomplete (`cancelled`) | Incomplete-only group returning `metrics: null`                                            |

### Hand-counted pooled values for Group A

- Run 1 (1 case): `tp=1, fp=0, fn=0, btp=1, bfp=0, clean=0, falseBlocks=0, inline=1`
- Run 2 (4 cases): `tp=1, fp=3, fn=3, btp=0, bfp=3, clean=3, falseBlocks=1, inline=4`
- Run 3 (2 cases): `tp=2, fp=1, fn=1, btp=1, bfp=1, clean=1, falseBlocks=1, inline=3`
- Incomplete runs (`failed`, `timed_out`): excluded from all pooled counts and denominators

Pooled totals across the 3 completed runs (7 cases):

- `precision = 4 / 8 = 0.5` (mean of run precisions is `23 / 36`)
- `recall = 4 / 8 = 0.5` (mean of run recalls is `23 / 36`)
- `blockingPrecision = 2 / 6` (mean of run blocking precisions is `0.5`)
- `falseBlockRate = 2 / 4 = 0.5` (mean of defined run false-block rates is `2 / 3`)
- `inlineCommentsPerPr = 8 / 7` (mean of run inline comments per PR is `7 / 6`)

## Assertions

- Every exposed numerator, count, and rate for Group A matches the pooled counts
  and differs from the unweighted mean of per-run percentages.
- Groups B, C, and D stay separated by exact `modelVersion` and `corpusDigest`
  even when case labels match.
- Empty denominators return `null` rather than `0` or `NaN`; incomplete runs are
  listed under `incompleteRuns` without affecting pooled counts; incomplete-only
  groups return `metrics: null`.
- Reversing, rotating, and interleaving the input receipts produces identical
  group identities and metric reductions.

## Limits

- The fixture uses synthetic, offline receipts constructed in the test file and
  passes empty `mappings`, `observations`, `admissions`, and `publications` with
  `asOfMs: 0` and `deadlineMs: 0`.
- First-review latency, actual cost and price estimation, release thresholds,
  live provider execution, and production storage are outside scope.
- This test verifies existing reduction behavior without changing production code
  or establishing whether any corpus satisfies an evaluation release gate.
