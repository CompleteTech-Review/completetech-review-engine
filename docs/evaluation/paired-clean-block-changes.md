# Paired clean pull request block changes

`pairedCleanBlockChanges` in `packages/evaluation/src/paired-clean-block-changes.ts`
compares two versioned evaluation configurations on the same corpus, agent and
preset pins to show which comparable clean pull requests start or stop false
blocking. The module is internal to `@ctr/evaluation` and is not exported from
the package root. It performs no I/O, persistence, or threshold gating.

## Reuse and membership rules

- **Validation and side totals**: delegates to `cleanPrBlockingRatesReport` for
  receipt integrity, recorded-reference provenance, exact replay deduplication,
  conflicting-receipt rejection, and canonical mapping validation.
- **Pinning and pairing**: follows the membership rules of
  `presetPairedQualityShift`:
  - `baseline` and `candidate` must share `corpusDigest`, `agent`,
    `agentVersion`, `preset` and `presetVersion`, and must select two distinct
    groups (for example different `model` or `modelVersion`).
  - Pull request identity is normalized with `repository.trim().toLowerCase()`
    and `pullRequestNumber`.
  - Input order does not change transition buckets, counts, or excluded rows.

## Classification and exclusions

Each normalized `(repository, pullRequestNumber)` across the two groups is
assigned to one outcome:

- **Comparable clean pairs** (`transitions` and `counts`): single run on each
  side, identical `caseId` set and `headDigest` values, and all mapped cases
  clean on both sides.
  - `both`: false-blocked on both baseline and candidate.
  - `neither`: not false-blocked on either side.
  - `baselineOnly`: false-blocked on baseline only (stopped false blocking).
  - `candidateOnly`: false-blocked on candidate only (started false blocking).
- **Excluded pull requests** (reported per side with `runId`, `clean`,
  `falseBlock`, and `reason`):
  - `ambiguous_run_membership`: more than one completed run in either group
    maps to the same normalized PR.
  - `no_matching_pull_request`: present in only one group.
  - `case_coverage_mismatch`: differing `caseId` sets or `headDigest` values.
  - `non_clean_pull_request`: matched coverage with a single run on each side,
    but at least one mapped case is non-clean (mixed or seeded) on either side.

## Reconciliation

`reconciliation.baseline` and `reconciliation.candidate` record each side's
`cleanPullRequests`, `excludedPullRequests`, `falseBlockedPullRequests`,
`cleanPullRequestFalseBlockRate`, `cleanPullRequestFalseBlockRateStatus`,
`unmappedCases`, and `coverage` from `cleanPrBlockingRatesReport`, alongside:

- `pairedCleanPullRequests + excludedCleanPullRequests === cleanPullRequests`
- `excludedNonCleanPullRequests === excludedPullRequests`
- `pairedFalseBlockedPullRequests + excludedCleanFalseBlockedPullRequests === falseBlockedPullRequests`
- `pairedCleanPullRequests + excluded.length === coverage.distinctPullRequests`

`matchesCleanReport` is `true` when all four identities hold.

`comparableRates` reports `baseline` and `candidate` false-block rates over the
comparable clean pairs, or `null` with status `'not_measured'` when there are
no comparable pairs.

## Limits

This report operates on offline recorded-reference receipts and caller-supplied
mappings. It does not invoke live providers, enforce thresholds, persist results,
or establish real-agent per-discipline false-block rates.
