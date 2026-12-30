# Split-batch replay reconstruction

This procedure describes how to reconstruct a single input for
`combinedPresetMetricsReport` from overlapping offline recording batches while keeping
the existing report contract unchanged.

## Identity and deduplication rules

Before calling `combinedPresetMetricsReport`, combine each array across the batches
according to the identity enforced by the underlying calculators:

1. **Evaluation receipts (`evaluations`)**: concatenate receipts across batches.
   `combinedPresetMetricsReport` (via `groupedReceiptReport`) deduplicates exact
   repeats keyed by `runId` after normalizing `results` order and ignoring `replayed`.
   If the same `runId` appears with different content, it throws `Conflicting receipts`.
2. **Pull-request mappings (`mappings`)**: deduplicate by `[evaluationRunId, caseId]`
   and reject any row whose canonical digest differs from an earlier row with the same
   key. Duplicate mapping rows are rejected by `baselineCostEvidenceReport`.
3. **Spend observations (`observations`)**: deduplicate by `[evaluationRunId, caseId]`
   and verify `reviewRunId` uniqueness across distinct cases. Reject any conflict on
   either key. Duplicate observation rows are rejected by `baselineCostEvidenceReport`.
4. **Admissions (`admissions`)**: deduplicate by
   `[runId, caseId, corpusDigest, configurationDigest, headDigest]` and reject any
   conflict. Duplicate admission rows are rejected by `firstReviewPresetEvidence`.
5. **Verified publications (`publications`)**: concatenate across batches.
   `firstReviewPresetEvidence` deduplicates exact repeats keyed by
   `[runId, caseId, corpusDigest, configurationDigest, headDigest, receiptId]` and
   throws `Conflicting publication receipt` when `publishedAtMs` differs.

Supply the same `asOfMs` and `deadlineMs` used for the whole recording set.

## Grouping and metric semantics

Groups are keyed by `corpusDigest` and the exact `agent`, `agentVersion`, `preset`,
`presetVersion`, `model`, and `modelVersion`. Timeout fields (`perCaseTimeoutMs`,
`totalTimeoutMs`) do not split a version group; multiple configuration digests in the
same group are sorted in `configurationDigests`, with the smallest digest defining the
representative `configuration`. A different `modelVersion` forms a separate group.

Incomplete runs (`failed`, `cancelled`, `timed_out`, `incomplete`) stay listed in
`incompleteRuns` and do not contribute to completed counts, quality ratios, cost
coverage, or `missingAdmissionCount`.

All seven requested measures are computed from the reconstructed counts rather than
from unweighted means of batch rates:

- **Precision**: `truePositives / (truePositives + falsePositives)` (`null` when 0)
- **Recall**: `truePositives / (truePositives + falseNegatives)` (`null` when 0)
- **Blocking-finding precision**: `blockingTruePositives / (blockingTruePositives + blockingFalsePositives)` (`null` when 0)
- **False-block rate**: `falseBlocks / cleanCases` (`null` when 0)
- **Inline comments per PR**: `sum(inlineComments) / completedCases`
- **Time to first review**: `firstReview.durationsMs` (sorted), plus `sampleCount`,
  `pending`, `failed`, and `late`
- **Cost per PR**: `costPerPr` over complete mapped/observed cases, preserving a
  measured spend of `0`

## Verification

`packages/evaluation/test/preset-split-batch-replay.test.ts` checks that:

- Two unequal overlapping batches with an exact receipt replay, two configuration
  digests in one version group, a second model revision, and an incomplete run produce
  the same report as the whole recording set.
- Reversing batch order leaves groups and metrics identical.
- Hand-counted totals match all seven measures and differ from means of batch rates.
- Zero denominators return `null`.
- Conflicting receipt replays, mappings, observations, admissions, and publications
  are rejected.

All inputs in that test are synthetic offline fixtures. They contain no production
figures, live publication evidence, or quality targets.
