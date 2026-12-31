# Review latency by pull request

`reviewLatencyByPullRequest` in
`packages/evaluation/src/review-latency-by-pull-request.ts` is a private offline
helper that adds a pull-request-level latency breakdown alongside the case-level
`firstReviewPresetEvidence` report. It is not exported from `@ctr/evaluation`.

## Semantics

- **Validation reuse.** Input receipts, admissions, verified publications, `asOfMs`,
  and `deadlineMs` are validated and aggregated by `firstReviewPresetEvidence`.
  Existing case-level `firstReview` fields, `missingAdmissionCount`, `metrics`,
  `timeToFirstReview` (`null`), and `timeToFirstReviewStatus` (`'not_measured'`) are
  returned unchanged.
- **Mapping convention.** Case-to-PR mappings follow
  `EvaluationCasePullRequestMapping` from `baseline-cost-evidence`: each mapping
  must reference a completed `(evaluationRunId, caseId)` pair, match that run's
  trusted `preset`, carry a positive safe-integer `pullRequestNumber`, and carry a
  nonempty `repository` with no leading or trailing whitespace. Duplicate mappings,
  unknown cases, incomplete-run mappings, and preset mismatches are rejected.
- **Pinned grouping.** Within each pinned `(corpusDigest, agent, agentVersion,
preset, presetVersion, model, modelVersion)` group, entries are grouped
  case-insensitively by `(repository, pullRequestNumber)`; the emitted repository
  name is lowercase. Repositories sharing a PR number remain distinct. See
  [`latency-repository-identity.md`](latency-repository-identity.md) for details.
  Results are sorted deterministically.
- **Earliest eligible verified review.** Each verified publication is paired strictly
  with its own matching `(runId, caseId, corpusDigest, configurationDigest,
headDigest)` admission and must satisfy `publishedAtMs >= admittedAtMs` and
  `publishedAtMs <= asOfMs`. Exact retries are deduplicated by `firstReviewPresetEvidence`.
  The PR summary reports the earliest eligible publication with that matched
  admission's `admittedAtMs`, `headDigest`, `receiptId`, `durationMs`, and `late`
  flag. Timestamps from different heads are never paired.
- **Counts and unresolved mappings.** Each PR entry retains `caseCount`,
  `observedCases`, `pending`, `failed`, `late`, and `missingAdmissionCount` (for
  mapped completed cases that have no admission). Missing observations produce
  `earliestVerifiedReview: null` with no invented duration. Admitted cases without a
  PR mapping are retained on the group under `unresolvedMappingCount` and
  `unresolvedMappings`.

## Trust assumptions and limits

- All inputs (`receipts`, `admissions`, `publications`, and `mappings`) are
  caller-supplied, offline, and already isolated to a single tenant. This helper
  performs no authentication, database reads, provider calls, or network I/O.
- Canonical plain-data and dense-array checks reject proxies, symbol keys, extra
  properties, and non-JSON values, consistent with `firstReviewPresetEvidence`.
- Offline latency breakdowns do not establish live GitHub delivery, durable receipt
  storage, or runtime SLO compliance. Maintainers still need verified §18A results
  from `#409` to establish baseline metrics and targets.
