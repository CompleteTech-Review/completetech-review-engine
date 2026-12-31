# Preset cost distribution (single-run vs multiple-run PRs)

`presetCostDistributionReport` in `packages/evaluation/src/preset-cost-distribution.ts`
extends `baselineCostEvidenceReport` offline to explain how repeated reviews contribute to
actual cost per pull request within each exact corpus and versioned agent, preset, and
model group.

## Reuse and input discipline

- Input rows (`evaluations`, `mappings`, and `observations`) are validated row by row with
  `evaluationDocumentDigest` and copied to plain JSON snapshots before calling
  `baselineCostEvidenceReport`. Sparse arrays, accessors, serialization hooks, and
  non-JSON values are rejected without invoking hooks.
- All receipt integrity, replay deduplication, mapping checks, observation identity
  uniqueness, and preset matching continue to flow through `baselineCostEvidenceReport`.
- Existing `costPerPr` fields—including totals, averages, `medianActualMicros`, and
  `p95ActualMicros`—are preserved unchanged. No pricing or baseline artifacts are modified.

## Partitioning and reconciliation

For each group with complete cost coverage (`costCoverage.complete === true` and
`costPerPrStatus === 'measured'`), observations are aggregated by pull request using the
case-insensitive repository name and positive PR number (matching
`buildCostPerPullRequestReport`). Identical PR numbers in different repositories stay
separate.

Each pull request is assigned to one of two disjoint partitions:

- `singleRun`: pull requests with exactly one observed run in the group.
- `multipleRun`: pull requests with two or more observed runs in the group.

Each partition reports `pullRequests`, `runs`, `actualMicros`, and
`averageActualMicrosPerPr` (`0` when the partition has zero PRs). Valid observed zero
costs remain measured.

All integer accumulations and the final reconciliation use safe integer addition
(`Number.isSafeInteger`). Totals that exceed safe integer precision throw an error. The
combined `reconciliation` counts and `actualMicros` must match
`group.costPerPr.pullRequests`, `group.costPerPr.runs`, and
`group.costPerPr.totalActualMicros`.

Groups with incomplete cost coverage report `costDistribution: null` and
`costDistributionStatus: 'unavailable'`.

## Scope and limits

This is an internal offline evaluator. It performs no database, network, or provider
access, does not authenticate caller-supplied inputs, and is not a substitute for live
baseline cost evidence required by the M1 exit gate.
