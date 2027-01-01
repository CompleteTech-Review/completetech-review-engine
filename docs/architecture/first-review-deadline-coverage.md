# First-review deadline coverage

`firstReviewDeadlineCoverage` in
`packages/evaluation/src/first-review-deadline-coverage.ts` is an internal
offline helper layered over `reviewLatencyByPullRequest`. For each versioned
`(corpusDigest, agent, agentVersion, preset, presetVersion, model,
modelVersion)` group, it counts how many mapped pull requests have a verified
first review within the caller-supplied `deadlineMs` at the supplied cutoff
`asOfMs`.

It delegates receipt, admission, publication, cutoff, mapping, and tie-break
validation to `reviewLatencyByPullRequest` and reads only each mapped PR's
canonical `earliestVerifiedReview` and `earliestVerifiedReview.late` flag. It
never sets a service target, never reads live timestamps, and never changes
stored evaluation metrics.

## Partitioning and counts

Each mapped `(repository, pullRequestNumber)` in `group.pullRequestLatency`
falls into exactly one bucket:

- `withinDeadlinePullRequests`: `earliestVerifiedReview !== null` and
  `earliestVerifiedReview.late === false` (durations exactly equal to
  `deadlineMs` are within the deadline).
- `lateFirstReviewPullRequests`: `earliestVerifiedReview !== null` and
  `earliestVerifiedReview.late === true`.
- `noVerifiedPublicationPullRequests`: `earliestVerifiedReview === null`.

These three counts always sum to `mappedPullRequests`.

Case-level `pending`, `failed`, `missingAdmission`, and `late` counts are
preserved in `overlappingCaseCounts` by summing the per-PR values from
`group.pullRequestLatency`. They are kept separate because multiple cases on
the same PR can be pending, failed, late, or missing an admission at once, so
they cannot be read as distinct PR counts.

Unresolved mappings (`unresolvedMappingCount` and `unresolvedMappings`) are
reported separately and excluded from `mappedPullRequests` and from every ratio
denominator. Every ratio (`withinDeadlineRatio`, `lateFirstReviewRatio`,
`noVerifiedPublicationRatio`) includes `numerator`, `denominator`,
`denominatorLabel: 'mappedPullRequests'`, and `value` (`null` when
`mappedPullRequests === 0`).

## How this complements duration distributions

`firstReviewPrDistribution` summarizes nearest-rank latency percentiles
(`p50Ms`, `p95Ms`, `p99Ms`, `minMs`, `maxMs`) over measured PRs only. That
answers how fast verified first reviews were once published, but a distribution
alone can look healthy when many mapped PRs have no verified publication yet or
when a faster rerun appears on a later case.

`firstReviewDeadlineCoverage` complements that distribution by using all
`mappedPullRequests` as the explicit denominator, pinning each PR to its
canonical earliest verified review, separating late verified reviews from PRs
with no verified publication, and keeping overlapping case-level counts and
unresolved mappings visible alongside the ratios.

## Scope and limits

These helpers operate strictly on caller-supplied offline evidence and do not
verify live GitHub publications, durable receipt storage, or production
telemetry. No SLO or service target is configured by this module.
