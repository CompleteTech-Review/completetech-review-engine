# Paired review latency

`pairedReviewLatency` in `packages/evaluation/src/paired-review-latency.ts` is
a private offline helper that compares pull-request-level time to first review
between two explicit versioned groups on the same corpus over
`reviewLatencyByPullRequest`. It is not exported from `@ctr/evaluation`.

## Semantics

- **Explicit group selection.** Callers supply `left` and `right` selectors
  containing `{ corpusDigest, configuration }`. Both selectors must share the
  same `corpusDigest`, resolve to distinct versioned
  `(corpusDigest, agent, agentVersion, preset, presetVersion, model, modelVersion)`
  groups, and each match exactly one group returned by
  `reviewLatencyByPullRequest`.
- **Pairing key.** Observations are paired by normalized (lowercased)
  `repository`, `pullRequestNumber`, and matching reviewed `headDigest` from
  each side's `earliestVerifiedReview`. Repositories sharing the same PR number
  stay distinct. Existing tie-breaking in `reviewLatencyByPullRequest`
  (`publishedAtMs`, `admittedAtMs`, `runId`, `caseId`, `headDigest`,
  `receiptId` ascending) is preserved unchanged.
- **Per-PR durations and signed difference.** Each paired entry retains
  `leftDurationMs`, `rightDurationMs`, both `earliestVerifiedReview` records
  (including `late`), and `deltaMs = rightDurationMs - leftDurationMs` (negative
  means `right` was faster than `left`; positive means `right` was slower).
  This exposes divergent PR outcomes even when aggregate latency is equal.
- **Separate accounting for non-paired PRs.**
  - `mismatchedHeads`: both sides have a measured earliest verified review on
    the same normalized repository and PR number, but different `headDigest`.
  - `missingSides`: a PR appears on only one side (`missingSide: 'left'` or
    `'right'`), carrying the present side's `PullRequestLatencySummary`.
  - `unobservedPullRequests`: a PR appears on both sides, but at least one side
    lacks an `earliestVerifiedReview`. Each side is classified using the
    existing report's distinctions: `'measured'`, `'pending'`, `'failed'`,
    `'pending_and_failed'`, or `'missing_admission'`.
  - `asOfMs` is never substituted for a missing publication.
- **Preserved group evidence.** Both `left.evidence` and `right.evidence` keep
  `totalPullRequests`, `measuredPullRequests`, `pendingPullRequests`,
  `failedPullRequests`, `latePullRequests`, `missingAdmissionPullRequests`,
  `unresolvedMappingCount`, `unresolvedMappings`, `missingAdmissionCount`,
  `firstReview`, `timeToFirstReview` (`null`), and `timeToFirstReviewStatus`
  (`'not_measured'`). No new thresholds or storage are introduced.

## Input limits and evidence boundaries

- Inputs are caller-supplied, offline, single-tenant data. This helper performs
  no authentication, database reads, provider calls, or network I/O.
- Canonical plain-data, dense-array, and per-document JSON/proxy checks are
  enforced on selectors and delegated to `reviewLatencyByPullRequest` for all
  rows and mappings.
- Offline paired latency reports do not substantiate live GitHub delivery,
  durable receipt storage, or owner-approved latency targets. Verified §18A
  results from `#409` remain separate work.
