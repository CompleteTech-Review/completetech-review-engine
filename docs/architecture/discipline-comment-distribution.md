# Discipline comment distribution

`inlineVolumeDistributionReport` in
`packages/evaluation/src/inline-volume-distribution.ts` aggregates per-PR inline
comment frequencies across whole presets, which can conceal which discipline
produced unusually noisy reviews.

`disciplineCommentDistributionReport` in
`packages/evaluation/src/discipline-comment-distribution.ts` adds an internal,
offline frequency distribution broken down by trusted discipline label.

## Inputs and validation

- Reads `corpus`, `assignments`, `runs` and `mappings` once from own enumerable
  data descriptors on a plain, non-array, non-`Proxy` input object.
- Captures bounded snapshots of `runs` and `mappings` via
  `captureMappedInlineCommentsInput`, preventing inherited custom iteration on
  caller-owned arrays.
- Validates corpus identity, trusted case assignments (including rejecting
  duplicate or contradictory `caseId` assignments), receipt digests, replay
  deduplication and incomplete runs via `disciplineReceipts`.
- Validates every pull-request mapping against completed runs and cases via
  `mappedInlineCommentsReportFromSnapshot` using the same captured snapshot.

## Grouping and counting

- Groups rows by exact corpus identity (`id`, `revision`, `digest`), exact
  versioned configuration (`agent`, `agentVersion`, `preset`, `presetVersion`,
  `model`, `modelVersion`) and `discipline`.
- Deduplicates repeated identical receipts by `runId` and keeps incomplete runs
  in `incompleteRuns` without including them in measured coverage or frequency
  counts.
- Sums `inlineComments` across all mapped cases within each
  `(evaluationRunId, normalizedRepository, pullRequestNumber, discipline)`
  before counting frequencies, where `normalizedRepository` is trimmed and
  lowercased. Zero-comment reviews are preserved in the frequency table.
- Computes `maximum` with a linear scan (avoiding engine argument-count limits)
  and sorts `maximum.pullRequests` deterministically by `evaluationRunId`,
  `repository` and `pullRequestNumber`.
- Reports `inlineCommentCoverage` (`completedCases`, `mappedCases`,
  `unmappedCases`, `distinctPullRequests`, `complete`) for each group. When any
  completed case in a discipline group is unmapped (or there are no completed
  mapped cases), `inlineCommentsPerMappedPr` and `inlineVolumeDistribution` are
  withheld as `null` with status `'not_measured'`.

## Why discipline PR counts can overlap

A single pull request in a completed run can have cases assigned to more than
one discipline. Within each discipline group, that `(evaluationRunId,
normalizedRepository, pullRequestNumber)` is counted once as a review using only
the inline comments produced by cases assigned to that discipline.

As a result:

- Summing `inlineCommentCoverage.distinctPullRequests` (or
  `inlineVolumeDistribution.reviews`) across discipline groups for the same
  configuration can exceed the preset-level `distinctPullRequests` reported by
  `inlineVolumeDistributionReport`.
- Summing `totalInlineComments` across disciplines still equals the preset-level
  `totalInlineComments` because each case has exactly one trusted discipline
  assignment.
- For a single-discipline corpus, all totals, coverage counts, averages and
  frequency entries reconcile directly with `inlineVolumeDistributionReport`.

## Scope and limits

- Offline only: performs no database, network, GitHub API or model provider I/O.
- Scoring, thresholds and `packages/evaluation/src/index.ts` exports are
  unchanged.
- Does not authenticate caller-supplied receipts, assignments or mappings
  against live GitHub pull request state or verify tenant isolation.
- Enforces the existing bounds from `disciplineReceipts` (1–32 assignments, up
  to 10,000 runs) and `captureMappedInlineCommentsInput` (up to 10,000
  evaluations, 320,000 mappings).
