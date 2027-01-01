# Preset metric attribution replay

Synthetic offline replay verifying how `combinedPresetMetricsReport` attributes
quality, cost, and first-review metrics when the same pull request number appears
across multiple repositories, revisions, and presets.

## Test file and command

Test suite: [preset-metric-attribution.test.ts](../../packages/evaluation/test/preset-metric-attribution.test.ts)

Focused Vitest command (single worker):

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-metric-attribution.test.ts
```

## What the replay proves

The fixture reuses the repository's `EvaluationReceipt`, `evaluationDocumentDigest`,
and `aggregateEvaluationScores` constructors with three interleaved cohorts sharing
`corpusDigest` and pull request number `42`:

- **`reviewer` v1 / `standard` v1 / `model` v1**: includes a `failed` run before
  the first completion, a repeat review of `example/alpha#42` across two revisions
  (mixed-case `Example/Alpha` maps to the same PR bucket), a second repository
  `example/beta#42`, and a `0`-micro actual cost observation. Confirms the
  incomplete run is excluded from denominators while remaining in `incompleteRuns`,
  `0` actual cost counts as measured, and hand-computed denominators hold:
  - `precision = 3 / 5`, `recall = 3 / 4`, `blockingPrecision = 2 / 4`
  - `falseBlocks = 1`, `cleanCases = 1`, `falseBlockRate = 1`
  - `inlineCommentsPerPr = 4 / 3`
  - `costPerPr`: `pullRequests = 2`, `runs = 3`, `totalActualMicros = 1000`,
    `averageActualMicros = 500`, `medianActualMicros = 500`, `p95ActualMicros = 600`
  - `firstReview`: `sampleCount = 3`, `pending = 1`, `failed = 0`, `late = 2`,
    `durationsMs = [40, 120]`
- **`reviewer` v1 / `standard` v2 / `model` v1**: omits the cost observation for
  one completed case in this cohort only. Confirms `costCoverage.complete = false`,
  `costPerPr = null`, and `costPerPrStatus = 'not_measured'` stay isolated to this
  cohort while `firstReview` remains populated and `blockingPrecision` is `null`
  when there are no blocking findings.
- **`reviewer` v1 / `strict` v1 / `model` v1**: records a `0`-micro cost observation
  as measured and omits one admission (`missingAdmissionCount = 1`) without affecting
  either `standard` cohort.

The suite also verifies:

- **Order independence**: reversing and rotating `evaluations`, `mappings`,
  `observations`, `admissions`, and `publications` produces identical output.
- **No silent cross-group improvement**: relabeling a mapping's `preset`, pointing a
  mapping at an incomplete run, moving a cost observation to another cohort's case,
  or rebinding an admission or verified publication to a different
  `configurationDigest` or `headDigest` throws instead of shifting metrics into
  another group.

## Scope and limits

All receipts, mappings, cost observations, admissions, and publications are
synthetic and offline. This replay does not set precision or cost floors, does not
claim a production or M1 baseline, and does not write to any companion repository.
