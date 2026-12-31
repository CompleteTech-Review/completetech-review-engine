# Clean pull request blocking rates

`cleanPrBlockingRatesReport` in `packages/evaluation/src/clean-pr-blocking-rates.ts`
measures false-block rates at the mapped pull request level alongside the existing
clean-case metrics from `groupedReceiptReport`. The module is internal to
`@ctr/evaluation` and is not exported from the package root. It performs no
database, network, or provider I/O.

## Input assumptions

- **Receipts and configurations**: supplied as `{ receipt, configuration }` pairs
  from the same trusted tenant, validated through `groupedReceiptReport` (digest
  bindings, recorded-reference provenance, completed metric consistency, exact
  replay deduplication, and rejection of conflicting receipts for a run).
- **Case-to-PR mappings**: caller-trusted, same-tenant
  `EvaluationCasePullRequestMapping` records that map each completed case to a
  non-empty repository string, a positive safe integer `pullRequestNumber`, and a
  `preset` matching the run's configuration. Mappings are copied through JSON after
  canonical digest validation, so accessors, hooks, and non-JSON values are rejected.
  Duplicate, conflicting, mismatched, malformed, or incomplete-run mappings are
  rejected.
- **Run-scoped repository identity**: pull request identity is keyed by
  `(evaluationRunId, repository.trim().toLowerCase(), pullRequestNumber)`. Repeated
  PR numbers across different repositories or across different runs within a group
  are counted separately.

## Aggregation semantics

Groups are pinned by corpus digest and versioned agent, preset, and model identity,
preserving all published fields from `groupedReceiptReport` (`cleanCases`,
`falseBlocks`, `falseBlockRate`, `inlineCommentsPerPr`, `timeToFirstReview`,
`costPerPr`, and incomplete runs).

Within each group:

- A mapped pull request is **clean** only if every completed case mapped to it has
  `clean: true`.
- A mapped pull request with any non-clean case (seeded or mixed) is counted under
  `excludedPullRequests` and does not enter `cleanPullRequests` or
  `falseBlockedPullRequests`, even if one of its clean cases false-blocked.
- A clean mapped pull request is counted **once** under `falseBlockedPullRequests`
  when any of its associated cases has `falseBlock: true`. Advisory findings on
  clean cases have `falseBlock: false` and do not count as false blocks.
- `cleanPullRequestCoverage` reports `completedCases`, `mappedCases`,
  `unmappedCases`, `distinctPullRequests`, and `complete`.
- `cleanPullRequestFalseBlockRate` is `falseBlockedPullRequests / cleanPullRequests`
  with status `'measured'` only when mapping coverage is complete and
  `cleanPullRequests > 0`. Otherwise the rate is `null` with status
  `'not_measured'`.

## Limits

This report operates on offline recorded-reference receipts and synthetic or
caller-supplied mappings. It does not invoke providers, authenticate mapping
provenance beyond structural validation, or establish real-agent per-discipline
false-block rates.
