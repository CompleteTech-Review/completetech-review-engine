# Admitted preview inline selection

This note records offline evidence for suggestion ownership when
`previewAdmittedSuggestions` routes findings through inline selection and the original
finding index differs from the displayed comment index (`CTR-E10-F03-T02`, #396).

## Test suite

[admitted-preview-inline-selection.test.ts](../../apps/worker/test/admitted-preview-inline-selection.test.ts)
drives `previewAdmittedSuggestions` with a synthetic `AdmittedCaptureReader` serving
three right-side JavaScript files (`src/alpha.js`, `src/beta.js`, `src/gamma.js`) with
valid Git blob hashes, matching diffs, and SHA-256 content hashes. The policy sets
`maxInlineComments` to `2` across four findings: one unprovable (summary-only)
occurrence where `startLine` exceeds `line`, and three eligible occurrences with
distinct expected and replacement lines, including a multi-line range on `src/beta.js`.

## Verified properties

- **Index decoupling across severity orders:** With the unpositionable occurrence placed
  before or between eligible occurrences and severity orders varied so finding order
  differs from severity order, each rendered comment matches its own `path`, `line`,
  `start_line`, `side`, title, suggestion replacement, and `noiseBudget.inlineFindingIds`
  entry.
- **No leakage of omitted candidates:** Neither the summary-only occurrence's
  replacement nor the budget-omitted eligible occurrence's replacement appears on any
  rendered inline comment. `noiseBudget.summaryFindingIds` records both unselected
  occurrences.
- **Moving the unpositionable occurrence:** Placing the summary-only occurrence at
  indices `0`, `1`, `2`, and `3` for the same eligible severities produces identical
  `inlineFindingIds` and identical rendered comments.
- **Rejected replacements preserve ordinary comments:** Repeating the reordered
  selection with wrong expected text, invalid JavaScript syntax, and a
  sanitizer-rejected replacement leaves the affected inline comment intact without
  suggestion markup while keeping the other selected suggestion and its exact range.
- **Admission and dry-run invariants:** Every case asserts that `reader.read` runs twice
  with `{ tenantId, runId, expectedHeadSha }`, `reader.close` is not called,
  `review.commit_id` equals the reviewed head SHA, and `writes` is empty.

## Scope and limits

No ordering policy, language support, or production code was changed. This evidence
covers offline dry-run composition from a synthetic admitted capture only. Authoritative
reviewed-commit membership, final head rechecks, and live GitHub publication remain open
under [suggestion-boundary.md](suggestion-boundary.md) and #396.
