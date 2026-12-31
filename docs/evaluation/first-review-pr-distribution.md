# First-review PR latency distribution

`firstReviewPrDistribution` in
`packages/evaluation/src/first-review-pr-distribution.ts` is a private offline
helper that summarizes pull-request-level first-review latency percentiles on
top of `reviewLatencyByPullRequest`. It is not exported from `@ctr/evaluation`.

## Semantics

- **Reuse and grouping.** All input validation, admission/publication binding,
  retry deduplication, and PR-level earliest-review selection are delegated to
  `reviewLatencyByPullRequest`. Groups remain pinned by
  `(corpusDigest, agent, agentVersion, preset, presetVersion, model, modelVersion)`.
  Repositories that share the same `pullRequestNumber` stay distinct because
  PR buckets are keyed by `(repository, pullRequestNumber)`.
- **One duration per mapped PR.** Each mapped PR contributes at most one
  duration, taken from `earliestVerifiedReview.durationMs`. The existing tie
  break in `reviewLatencyByPullRequest` is preserved unchanged:
  `publishedAtMs`, `admittedAtMs`, `runId`, `caseId`, `headDigest`, and
  `receiptId` ascending. A slower first publication followed by a faster rerun
  on the same PR keeps the slower first publication's duration.
- **Rank convention.** Percentiles use the `nearest-rank` convention: for an
  ascending-sorted array of `n > 0` durations, percentile `p` returns
  `sorted[Math.ceil((p / 100) * n) - 1]` (clamped to `[0, n - 1]`). This
  matches the nearest-rank `p95` convention used in `packages/core/src/cost-per-pr.ts`.
  No interpolation is performed, and the summary reports
  `rankConvention: 'nearest-rank'`.
- **Missing observations and no pass threshold.** When a group has no measured
  PRs (`measuredPullRequests === 0`), `durationsMs` is `[]` and `percentilesMs`
  is `null`—missing observations never produce `0` ms. Alongside the
  distribution, each group preserves `totalPullRequests`,
  `measuredPullRequests`, `unobservedPullRequests`, `pendingPullRequests`,
  `failedPullRequests`, `latePullRequests`, `missingAdmissionPullRequests`,
  `unresolvedMappingCount`, `unresolvedMappings`, `pullRequestLatency`,
  `firstReview`, `missingAdmissionCount`, `timeToFirstReview` (`null`), and
  `timeToFirstReviewStatus` (`'not_measured'`). No pass threshold or gate
  verdict is applied.

## Input limits and evidence boundaries

- Inputs are caller-supplied, offline, single-tenant data. This helper performs
  no authentication, database reads, provider calls, or network I/O.
- Canonical plain-data, dense-array, and per-document JSON/proxy checks are
  inherited from `reviewLatencyByPullRequest` and `firstReviewPresetEvidence`.
  Invalid mappings, duplicate mappings, preset mismatches, padded repositories,
  unbound publications, conflicting retry receipts, and malformed containers
  are rejected.
- Offline latency distributions do not substantiate live GitHub delivery,
  durable receipt storage, or runtime SLO compliance. Verified §18A results
  from `#409` and any owner-approved latency target remain separate work.
