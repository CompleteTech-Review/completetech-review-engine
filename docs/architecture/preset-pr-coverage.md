# Preset pull-request paired coverage

`presetPrCoverageReport` in `packages/evaluation/src/preset-pr-coverage.ts` is an
internal offline helper in `@ctr/evaluation` that shows which distinct repository and
pull-request pairs have both actual cost evidence and a verified first review within
each recorded preset group. It is intentionally not re-exported from
`packages/evaluation/src/index.ts`.

## Input contract

The helper accepts one plain data object with exact keys:

- `evaluations`: dense array of `GroupedReceiptInput` rows (`receipt`, `configuration`)
- `mappings`: dense array of `EvaluationCasePullRequestMapping` rows
- `observations`: dense array of `EvaluationCaseCostObservation` rows
- `admissions`: dense array of `SyntheticReviewAdmission` rows
- `publications`: dense array of `VerifiedReviewPublication` rows
- `asOfMs`, `deadlineMs`: safe non-negative integers

Before calling `baselineCostEvidenceReport` and `reviewLatencyByPullRequest`, the
helper validates each row with `evaluationDocumentDigest` and snapshots it to plain
JSON once. Both downstream reports and the paired PR rollup read that single validated
snapshot. Proxies, sparse arrays, extra/symbol keys, accessors, and non-JSON values
are rejected so a value cannot change between passes.

## Grouping and denominator

Groups preserve exact `(corpusDigest, agent, agentVersion, preset, presetVersion,
model, modelVersion)` identities. Within each group:

- The PR coverage denominator `prCoverage.mappedPullRequests` is the count of distinct
  `(repository, pullRequestNumber)` pairs mapped to completed cases in that group.
  The same PR number in two different repositories counts as two pairs.
- `prCoverage.missingMappingCount` and `prCoverage.missingMappings` expose completed
  cases with no case-to-PR mapping separately; they are not folded into
  `mappedPullRequests`.
- `unresolvedMappingCount` and `unresolvedMappings` from
  `reviewLatencyByPullRequest` continue to expose admitted cases lacking a mapping.
- Incomplete runs stay in `incompleteRuns` and are excluded from the PR denominator.

## Zero spend, absent spend, and paired coverage

For each mapped PR pair in a group:

- `costStatus: 'absent'`, `totalActualMicros: null`, `hasActualCost: false`: zero
  mapped cases have a cost observation.
- `costStatus: 'incomplete'`, `totalActualMicros: null`, `hasActualCost: false`:
  some but not all mapped cases on a multi-case PR have a cost observation.
- `costStatus: 'zero'`, `totalActualMicros: 0`, `hasActualCost: true`: all mapped
  cases have a cost observation and their actual spend sums to `0`.
- `costStatus: 'positive'`, `totalActualMicros: <sum>`, `hasActualCost: true`: all
  mapped cases have a cost observation and their actual spend sums to a positive value.

`hasVerifiedFirstReview` is `true` when at least one admitted case mapped to that PR
has a verified publication at or before `asOfMs` (retries are deduplicated by
`receiptId` and the earliest publication wins). `completePairedCoverage` is `true`
only when **both** `hasActualCost` and `hasVerifiedFirstReview` are `true` for the
same `(repository, pullRequestNumber)` pair. A cost observation on one PR and a
verified publication on another therefore never imply complete paired coverage.

`prCoverage.complete` is `true` only when `mappedPullRequests > 0`,
`missingMappingCount === 0`, and `pairedPullRequests === mappedPullRequests`.

## Limits

- This is an offline aggregation helper over caller-trusted, tenant-isolated inputs;
  it performs no database, provider, or network I/O and does not authenticate rows.
- It does not perform external baseline publication or apply quality thresholds.
- It does not change `docs/operations/runtime-slos.md` or satisfy live GitHub
  receipt verification or durable telemetry collection requirements.
