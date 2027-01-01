# Preset repeat inline volume

`presetRepeatInlineVolumeReport` in
`packages/evaluation/src/preset-repeat-inline-volume.ts` measures inline review
comment volume for pull requests reviewed across one or more completed
evaluation runs within each corpus and versioned configuration.

## Design

- Captures a single validated, bounded, plain snapshot via
  `captureMappedInlineCommentsInput` and computes the base report via
  `mappedInlineCommentsReportFromSnapshot` so the base report and repeat-volume
  aggregation share the exact same inputs.
- Uses the exact grouping key of `inline-volume-distribution`:
  `(corpusDigest, agent, agentVersion, preset, presetVersion, model, modelVersion)`.
- Deduplicates replayed receipts by `runId` (first occurrence wins) and ignores
  non-completed runs.
- Normalizes repository names with `trim().toLowerCase()`, keeping equal pull
  request numbers in different repositories distinct.
- Aggregates in two steps:
  1. Sum inline comments across mapped cases within each
     `(evaluationRunId, normalizedRepository, pullRequestNumber)` review.
  2. Aggregate those per-review totals by `(normalizedRepository, pullRequestNumber)`
     across distinct completed runs, reporting:
     - `distinctReviews`: count of distinct completed runs covering the PR
     - `repeated`: `distinctReviews > 1` (distinguishes single reviews from repeated reviews)
     - `totalInlineComments`: cumulative inline comments across all distinct reviews
     - `minInlineCommentsPerReview` / `maxInlineCommentsPerReview`: per-review range across runs
- Sorts `pullRequests` deterministically by normalized `repository` and
  `pullRequestNumber`.
- Reconciles group totals against the mapped report for every complete group
  (`totalReviews === inlineCommentCoverage.distinctPullRequests` and
  `totalInlineComments === group.totalInlineComments`), exposed via
  `reconcilesWithMappedReport`.
- When mapping coverage is incomplete (`!group.inlineCommentCoverage.complete`),
  sets `repeatInlineVolume` to `null` and `repeatInlineVolumeStatus` to
  `'not_measured'`.

## Run order implies no chronology

`EvaluationReceipt` runs carry no guaranteed wall-clock or PR revision timeline
in this report. Neither input array order nor `runId` order implies chronological
order of reviews. Accordingly, the report computes order-independent aggregates
(`distinctReviews`, `totalInlineComments`, `minInlineCommentsPerReview`,
`maxInlineCommentsPerReview`) and does not expose first/last values or deltas
between runs.

## Limits

- Offline only: performs no database, network, GitHub API or model provider I/O.
- Internal to `@ctr/evaluation`; not exported from `packages/evaluation/src/index.ts`.
- Does not modify publication or scoring code.
- Relies on caller-supplied, same-tenant case-to-PR mappings; does not verify
  mappings against live GitHub pull request state.
- Inherits per-entry document and array length bounds from
  `captureMappedInlineCommentsInput` (`10_000` evaluations, `320_000` mappings).

## Evidence level

Offline unit tests in
`packages/evaluation/test/preset-repeat-inline-volume.test.ts` cover zero
comments, uneven case counts per run, repository case variants, replayed runs,
cancelled runs, equal PR numbers in different repositories, group isolation by
corpus and versioned configuration, missing mappings (incomplete coverage),
reconciliation with the mapped report, and run-order independence.
