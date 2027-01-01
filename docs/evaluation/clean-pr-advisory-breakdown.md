# Clean pull request advisory breakdown

`cleanPrAdvisoryBreakdownReport` in `packages/evaluation/src/clean-pr-advisory-breakdown.ts`
distinguishes advisory noise from false blocking for fully clean, run-scoped
mapped pull requests. The module is internal to `@ctr/evaluation` and is not
exported from the package root. It performs no database, network, or provider I/O.

## Composition and snapshot

The report snapshots `evaluations` and `mappings` once via canonical digest
validation and JSON cloning, rejecting accessors, hooks, and non-JSON values
before invoking either composed report. It then composes:

- `cleanPrBlockingRatesReport` for receipt validation, replay deduplication,
  versioned group isolation, clean PR totals, mixed/seeded PR exclusions,
  mapping coverage, and the canonical `'measured' | 'not_measured'` status.
- `presetPrFindingRatesReport` for pooled per-PR `falsePositives` and unmapped
  finding counts.

For `clean` and `falseBlock` flags, it reads the validated `EvaluationCaseResult`
entries from the same snapshot, because `presetPrFindingRatesReport` does not
carry those flags.

## Aggregation semantics

Pull request identity is run-scoped:
`(evaluationRunId, repository.trim().toLowerCase(), pullRequestNumber)`.
Independent runs sharing a PR number or repeated PR numbers across repositories
are counted separately. Exact duplicate replay receipts are deduplicated, and
conflicting receipts for the same `runId` are rejected.

Within each versioned `(corpusDigest, agent, agentVersion, preset, presetVersion, model, modelVersion)` group:

- A mapped PR is **excluded** (`excludedPullRequests`) if any case mapped to it
  has `clean: false` (seeded or mixed), even if another clean case on that PR
  has advisory findings or a false block.
- Every fully clean mapped PR (`clean: true` on all mapped cases) falls into
  exactly one mutually exclusive bucket:
  1. **False block** (`falseBlockedPullRequests`): any mapped case has
     `falseBlock: true`, even if advisory false positives are also present on
     the same case or another case on the PR.
  2. **Advisory false positives only** (`advisoryOnlyPullRequests`): no mapped
     case has `falseBlock: true`, and pooled `falsePositives > 0` across the PR.
  3. **No false positives or block** (`noFalsePositivePullRequests`): no mapped
     case has `falseBlock: true`, and pooled `falsePositives === 0`.

The three counts reconcile with the existing clean PR denominator:

```text
noFalsePositivePullRequests
  + advisoryOnlyPullRequests
  + falseBlockedPullRequests
  === totalCleanPullRequests
  === cleanPullRequests
```

## Distinction from per-case rates

`groupedReceiptReport` reports per-case metrics (`cleanCases`, `falseBlocks`,
`falseBlockRate`, `falsePositives`) where each case is counted independently.
That cannot tell whether three advisory false positives happened on one noisy PR
or across three separate PRs, or whether a blocking finding occurred alongside
advisory comments on the same PR.

This report groups cases to the run-scoped mapped PR level so that:

- Multiple advisory-only cases on one clean PR count once as
  `advisoryOnlyPullRequests`.
- A false block alongside advisory findings on one clean PR counts once as
  `falseBlockedPullRequests` (and not as `advisoryOnlyPullRequests`).
- The clean PR denominator (`cleanPullRequests`) and
  `cleanPullRequestFalseBlockRate` remain unchanged from
  `cleanPrBlockingRatesReport`.

## Incomplete mappings and status

Incomplete mapping coverage is disclosed via both `cleanPullRequestCoverage`
(`completedCases`, `mappedCases`, `unmappedCases`, `distinctPullRequests`,
`complete`) and `unmapped` (`completedCases`, `truePositives`, `falsePositives`,
`falseNegatives`).

When coverage is incomplete or `cleanPullRequests === 0`, the canonical status
remains `'not_measured'` and both `cleanPullRequestFalseBlockRate` and
`advisoryOnlyPullRequestRate` are `null`. When coverage is complete and
`cleanPullRequests > 0`, status is `'measured'`, `cleanPullRequestFalseBlockRate`
is `falseBlockedPullRequests / cleanPullRequests`, and
`advisoryOnlyPullRequestRate` is `advisoryOnlyPullRequests / cleanPullRequests`.

## Limits

This report operates offline on recorded-reference receipts and caller-supplied
case-to-PR mappings. It does not invoke providers, authenticate mapping
provenance beyond structural validation, or establish real-agent per-discipline
false-block or advisory rates.
