# Comparison Markdown preview (synthetic-only)

This offline preview renderer supports `CTR-E18-F06-T02` (model comparison
export) and traces to `CTR-REQ-009` and `CTR-REQ-045`.

## Module

`renderComparisonMarkdown` in
[`apps/web/app/dashboard-preview/comparison/markdown.ts`](../../apps/web/app/dashboard-preview/comparison/markdown.ts)
converts the existing `Assessment` pair from
[`comparison.tsx`](../../apps/web/app/dashboard-preview/comparison/comparison.tsx)
into a deterministic Markdown preview suitable for offline inspection.

## Behavior

- **Alignment by identity:** unique finding IDs from both assessments are sorted
  in code-unit order so reordered input rows produce identical output without
  mutating the inputs.
- **Distinct votes and disagreements:** overlapping findings preserve each
  model's vote (`Agree`, `Disagree`, `Abstain`) and mark differing votes as
  `Overlap · Disagreement`.
- **Policy separation:** assessment status and policy decisions live in a
  separate table from the findings comparison table. Model votes are labeled
  explicitly as model assessments.
- **Incomplete and absent states:** missing or blank policy decisions render as
  `Policy decision unavailable`. Absent findings render as `Not reported` for
  completed assessments and `Not yet reported; assessment is incomplete` for
  running assessments.
- **Sanitization:** every displayed value is passed through
  `sanitizePublishedText(value, { singleLine: true })` from `@ctr/core`, with
  remaining line separators (`\r`, `\n`, `\u2028`, `\u2029`) normalized to
  spaces. This neutralizes embedded HTML/markup, `@mentions`, links,
  `#123`/`GH-123` references, table pipe delimiters, fenced code blocks, and
  line breaks.

## Synthetic-only boundary

This renderer is strictly for synthetic offline preview data:

- **No evidence destinations or raw evidence:** `finding.evidence.href`,
  `finding.evidence.label`, and raw evidence payloads are omitted from the
  output. Only presence (`Present (destination omitted pending disclosure approval)`)
  or absence (`Unavailable`) is rendered.
- **Local download only:** the preview offers a keyboard accessible browser
  download named `assessment-comparison.md`. It uses the same fictional pair
  shown on the page and never reads clipboard data or posts to GitHub.
- **Ambiguous identities:** export is unavailable when either assessment has
  duplicate finding IDs, since the renderer cannot align those findings
  unambiguously. The page displays the reason next to the disabled control.
- **Resource cleanup:** temporary download anchors are removed and object URLs
  are revoked after each attempt. Preparation failures are announced visibly.

## Open decision

Enabling review-thread export for real comparison evidence remains blocked on
owner approval of evidence disclosure and sanitization rules (`#885`).

## Local verification

```sh
pnpm --filter @ctr/core build
pnpm --filter @ctr/web test --maxWorkers=1 test/comparison-markdown.test.ts test/comparison-download.test.tsx
```
