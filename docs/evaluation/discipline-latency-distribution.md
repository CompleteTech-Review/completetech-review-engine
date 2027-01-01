# Discipline first-review latency distribution

`disciplineLatencyDistribution` in
`packages/evaluation/src/discipline-latency-distribution.ts` is a private
offline helper that summarizes pull-request-level nearest-rank first-review
latency percentiles by versioned evaluation group and discipline on top of
`disciplineFirstReview`. It is not exported from `@ctr/evaluation`.

## Semantics

- **Reuse and grouping.** All assignment, receipt, mapping, admission, and
  verified publication validation is delegated to `disciplineFirstReview` (and
  through it to `reviewLatencyByPullRequest`). Output groups remain pinned and
  deterministically ordered by `(corpusDigest, agent, agentVersion, preset,
presetVersion, model, modelVersion, discipline)`. Overlapping discipline
  assignments contribute independently to each assigned discipline and represent
  per-discipline views rather than disjoint partitions.
- **One duration per mapped repository and PR.** Within each versioned group and
  discipline, `disciplineFirstReview` keys pull-request buckets by
  `(repository.toLowerCase(), pullRequestNumber)`. Equal PR numbers in different
  repositories stay distinct, while repeated completed runs or multiple cases
  mapped to the same repository and PR contribute at most one duration taken
  from `earliestVerifiedReview.durationMs`. The existing earliest-review tie
  break (`publishedAtMs`, `admittedAtMs`, `runId`, `caseId`, `headDigest`,
  `receiptId` ascending) and replay deduplication are preserved unchanged.
- **Inclusion rules and preset parity.** `pullRequestDistribution` applies the
  same inclusion rules as `firstReviewPrDistribution`: a mapped PR enters
  `durationsMs` only when `earliestVerifiedReview !== null`. When all completed
  cases belong to a single discipline, each group's `pullRequestDistribution`
  matches `firstReviewPrDistribution` for that versioned group.
- **Rank convention.** Percentiles use the `nearest-rank` convention with no
  interpolation: for an ascending-sorted array of `n > 0` durations, percentile
  `p` returns `sorted[Math.ceil((p / 100) * n) - 1]` (clamped to `[0, n - 1]`),
  reporting `p50Ms` (median), `p95Ms`, `p99Ms`, `minMs`, and `maxMs` alongside
  `rankConvention: 'nearest-rank'`. This matches `firstReviewPrDistribution` and
  the nearest-rank `p95` convention in `packages/core/src/cost-per-pr.ts`.
- **Empty observations and non-measured evidence.** When a group has no measured
  PRs (`measuredPullRequests === 0`), `durationsMs` is `[]` and `percentilesMs`
  is `null`—missing observations never appear as `0` ms, whereas a verified
  review published at its admission timestamp produces a measured `0` ms
  observation. Each group retains `caseCount`, `missingMappingCount`,
  `unresolvedMappingCount`, `unresolvedMappings`, and `pullRequestLatency`
  alongside `totalPullRequests`, `measuredPullRequests`,
  `unobservedPullRequests`, `pendingPullRequests`, `failedPullRequests`,
  `latePullRequests`, and `missingAdmissionPullRequests`. No pass threshold is
  changed or applied.

## Input limits and evidence boundaries

- Inputs are caller-supplied, offline, single-tenant data. This helper performs
  no authentication, database reads, provider calls, or network I/O.
- Validation of duplicate assignments, incomplete-only assignments, conflicting
  receipts, preset-mismatched mappings, unbound publications, and malformed
  containers is inherited from `disciplineFirstReview` and
  `reviewLatencyByPullRequest`. Incomplete runs do not enter measured counts.
- Offline latency distributions do not substantiate live GitHub delivery,
  durable receipt storage, runtime SLO compliance, or a measured production
  baseline. Verified §18A results from `#409` and any owner-approved latency
  target remain separate work.
