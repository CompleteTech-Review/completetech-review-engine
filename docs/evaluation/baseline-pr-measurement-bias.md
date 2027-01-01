# Baseline PR measurement bias

`baselinePrMeasurementBias` in `packages/evaluation/src/baseline-pr-measurement-bias.ts`
is an internal offline companion to `baselineCostEvidenceReport`. It takes the same
caller-trusted, same-tenant `{ evaluations, mappings, observations }` input, clones
and validates the rows, and delegates receipt, mapping, preset, and
observation-identity validation to `baselineCostEvidenceReport`.

## Partitioning within each pinned group

Groups are pinned by corpus digest, agent and version, preset and version, and model
and version—the same grouping used by `groupedReceiptReport` and
`baselineCostEvidenceReport`. Repeated identical receipts with the same `runId` are
deduplicated before partitioning; conflicting duplicates are rejected. Failed or
otherwise incomplete runs stay in `incompleteRuns` and cannot receive mappings or
observations.

Within each group, every completed case is assigned using its validated mapping:

- Mapped cases are grouped by `(repository, pullRequestNumber)` using a collision-safe
  structured key (`JSON.stringify([repository, pullRequestNumber])`). Multiple
  reviews or cases mapped to the same PR are evaluated together for that PR's cost
  coverage:
  - `fullyMeasured`: every completed case mapped to the PR has a cost observation.
  - `partiallyMeasured`: at least one, but not all, completed cases mapped to the PR
    have a cost observation.
  - `unmeasured`: none of the completed cases mapped to the PR have a cost observation.
- Completed cases without a mapping are counted explicitly under `unmapped` with
  `observedCases: 0`.

## Pooled counts and reconciliation

Each partition pools `completedCases`, `observedCases`, `truePositives`,
`falsePositives`, `falseNegatives`, `blockingTruePositives`, `blockingFalsePositives`,
`cleanCases`, `falseBlocks`, and `inlineComments`. Derived rates (`precision`, `recall`,
`blockingPrecision`, and `falseBlockRate`) are `null` when their denominator is zero
rather than coercing an undefined ratio to zero.

Across `fullyMeasured`, `partiallyMeasured`, `unmeasured`, and `unmapped`, the pooled
counts reconcile directly to the original `baselineCostEvidenceReport` group totals:

- Sum of `completedCases` equals `group.completedCases` and `costCoverage.completedCases`.
- Sum of `observedCases` equals `costCoverage.observedCases`.
- Sum of mapped `completedCases` equals `costCoverage.mappedCases`.
- `unmapped.completedCases` equals `costCoverage.completedCases - costCoverage.mappedCases`.
- Summed finding, blocking, clean, false-block, and inline-comment counts match
  `group.metrics` when completed cases exist.

The original incomplete-cost rule is preserved unchanged: `costPerPr` is `null` and
`costPerPrStatus` is `not_measured` unless every completed case in the group is both
mapped and observed.

## Interpretation and limits

Comparing the pooled quality counts across `fullyMeasured`, `partiallyMeasured`,
`unmeasured`, and `unmapped` helps evaluation maintainers see whether missing cost
observations or missing PR mappings are concentrated on easier or harder PRs. Large
differences indicate potential selection bias when interpreting cost alongside quality
for the M1 sample.

This helper is strictly diagnostic and offline:

- It does not define acceptable bias thresholds or pass/fail criteria.
- It does not reweight, impute, or adjust `costPerPr` or precision metrics.
- It does not publish a baseline report or access storage, providers, or the network.

Evaluation maintainers and the milestone owner must supply real same-tenant M1
evidence, review any observed gap between partitions, and decide whether the sample is
representative before publishing baseline numbers.
