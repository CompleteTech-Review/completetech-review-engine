# Preset inline comment breakdown by PR class

`presetInlineCleanBreakdownReport` in
`packages/evaluation/src/preset-inline-clean-breakdown.ts` composes
`mappedInlineCommentsReport` with validated case-to-PR mappings to break down
inline comment volume by pull-request class within each corpus digest and
exact versioned agent, preset and model configuration.

## Classification and denominators

- Each `(evaluationRunId, normalized repository, pullRequestNumber)` tuple is
  classified once across all completed cases mapped to it in that run:
  - `clean`: every mapped case has `clean: true`.
  - `seeded`: every mapped case has `clean: false`.
  - `mixed`: at least one mapped case has `clean: true` and at least one has
    `clean: false`.
- Repository names are trimmed and lowercased for identity, matching
  `mappedInlineCommentsReport`.
- Two evaluation runs targeting the same repository and PR number are counted
  and classified separately, preserving the existing per-run PR denominator
  rules.
- Exact repeated receipts for the same `runId` count once; conflicting
  receipts, conflicting/duplicate case mappings, preset mismatches, and
  mappings for incomplete runs are rejected.
- Zero-comment reviews contribute to both `pullRequests` and
  `totalInlineComments` (with `0` comments).

## Coverage and reconciliation

- For each class (`clean`, `seeded`, `mixed`), the report returns
  `pullRequests`, `totalInlineComments`, `inlineCommentsPerPr` (`null` when
  `pullRequests === 0`), and `status` (`measured` or `not_measured`).
- When `inlineCommentCoverage.complete` is `false`, `inlineCommentsByClass` is
  `null` and `inlineCommentsByClassStatus` is `not_measured`, while retaining
  the coverage counts and missing-measurement semantics from
  `mappedInlineCommentsReport`.
- When coverage is complete:
  - The sum of `pullRequests` across `clean`, `seeded` and `mixed` equals
    `inlineCommentCoverage.distinctPullRequests`.
  - The sum of `totalInlineComments` across the three classes equals
    `totalInlineComments`.
  - The PR-weighted average across the three classes equals
    `inlineCommentsPerMappedPr`.

## Scope and limitations

The report performs no I/O, invokes no model or GitHub API, and leaves CI,
dashboards and target thresholds unchanged. Callers must supply trusted,
same-tenant receipts, configurations and case-to-PR mappings. Synthetic
offline tests do not substitute for live evaluation runs or owner decisions
on volume targets.
