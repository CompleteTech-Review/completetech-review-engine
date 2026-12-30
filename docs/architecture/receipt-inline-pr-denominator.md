# Inline comments per mapped pull request

`mappedInlineCommentsReport` is an internal offline report in `@ctr/evaluation` that
computes actual inline comments per mapped pull request per completed run for each
corpus and versioned `(agent, preset, model)` group. A pull request reviewed in two
different runs contributes two run/PR observations to the denominator.

## Why it exists

`groupedReceiptReport` divides `inlineComments` by `completedCases`. When an evaluation
corpus contains more than one case for the same pull request, that case-based ratio
understates inline comments per pull request. This module leaves `groupedReceiptReport`,
cost reporting and live reporting untouched and adds a separate PR-denominator view.

## Inputs and assumptions

- `evaluations`: array of `GroupedReceiptInput` records from a trusted, single-tenant
  store. Receipt validation, digest checks, replay deduplication and grouping are
  delegated directly to `groupedReceiptReport`.
- `mappings`: array of `EvaluationCasePullRequestMapping` records (reused from
  `baseline-cost-evidence.ts`). The caller is responsible for sourcing trusted,
  same-tenant mappings that bind each completed `(evaluationRunId, caseId)` to a
  `(repository, pullRequestNumber, preset)` tuple.
- Repository comparison is trimmed and case-insensitive (`repository.trim().toLowerCase()`)
  to match `buildCostPerPullRequestReport` in `@ctr/core`. The same pull request number
  in different repositories is treated as distinct pull requests.
- Each mapping must reference a completed receipt and case, have a non-empty repository
  name, a positive safe-integer pull request number and a preset matching the trusted
  evaluation configuration. Duplicate or conflicting mappings for the same
  `(evaluationRunId, caseId)` are rejected.
- Mappings are checked with `evaluationDocumentDigest` to reject non-JSON values,
  hooks and accessors.

## Output and coverage semantics

Each group preserves all fields from `GroupedReceiptReport['groups'][number]` and adds:

- `inlineCommentCoverage`: `completedCases`, `mappedCases`, `unmappedCases`,
  `distinctPullRequests` and `complete`. `distinctPullRequests` counts distinct
  `(evaluationRunId, normalized repository, pullRequestNumber)` observations, so the
  same pull request in separate runs is counted once for each run.
- `totalInlineComments`: sum of `inlineComments` across deduplicated completed cases in
  the group (`0` when there are no comments or no completed cases).
- `inlineCommentsPerMappedPr`: `totalInlineComments / distinctPullRequests` when
  `complete` is `true`, otherwise `null`.
- `inlineCommentsPerMappedPrStatus`: `'measured'` when `complete` is `true`, otherwise
  `'not_measured'`.

When any completed case lacks a mapping (or when a group has no completed cases, such
as a group with only cancelled runs), the ratio is withheld as `null` and missing
coverage is reported via `unmappedCases`.

## Limits

- Offline only: no database, network, GitHub API or model provider access is performed.
- Does not authenticate caller-supplied mappings or verify them against live GitHub
  pull request state.
- Does not change case-based `metrics.inlineCommentsPerPr`, `costPerPr` or
  `timeToFirstReview`.
- Not exported from the public `@ctr/evaluation` barrel; callers import it directly from
  `packages/evaluation/src/mapped-inline-comments.ts`.
