# Recorded inline occurrence replay evidence

`packages/evaluation/test/recorded-inline-occurrence-replay.test.ts` extends recorded
evaluation coverage beyond the single-position matrix in `recorded-matrix-replay.test.ts`
for cases where multiple findings share the same finding ID and only some occurrences
qualify for inline publication.

## What is exercised

- **Real composer and replay validation**: recordings are built from `runMockReview` and
  composed with `composeConsolidatedReview` using a snapshot-bound `DiffPositionContext`.
  `computeAgentDecision` and `deriveWorkflowState` recompute decision and workflow state
  for five synthetic findings sharing one ID (`shared-id-case`) alongside `clean-case`.
  Only `openEvaluationStore` from `@ctr/db` is replaced with a counting in-memory store.
- **Mixed occurrence eligibility and binding cap**: the five occurrences share a single
  finding ID across distinct and repeated locations:
  - line `1` (1 eligible occurrence, confidence `0.95`) — selected inline;
  - line `2` (2 eligible occurrences, confidence `0.90` and `0.85`) — both selected inline;
  - line `3` (1 eligible occurrence, confidence `0.80`) — pushed to summary by
    `maxInlineComments: 3`;
  - line `4` (1 ineligible occurrence, confidence `0.10` below `minimumConfidence: 0.7`)
    — summary-only.
    With `maxInlineComments: 3`, the stored `finish` payload records `actualFindings: 5` and
    `inlineComments: 3` for `shared-id-case` and `0` for `clean-case`, yielding
    `inlineCommentsPerPr: 1.5` in `groupedReceiptReport`. A second run with
    `maxInlineComments: 1` stores `inlineComments: 1` (`inlineCommentsPerPr: 0.5`) while
    keeping `actualFindings: 5`.
- **Receipt replay deduplication**: re-running the completed `maxInlineComments: 3` run
  returns `replayed: true` with the same `evidenceDigest`, does not call `finish` a second
  time, and leaves `groupedReceiptReport` unchanged when both the original and replayed
  receipts are supplied.
- **Pre-claim mutation rejections**: two mutations keep `summary.findings` (`total: 5`,
  `inline: 3`, `summaryOnly: 2`) and both `inlineFindingIds` and `summaryFindingIds`
  identical while altering comment lines:
  - moving comment index `1` from line `2` to the ineligible summary-only line `4`;
  - moving comment index `1` from line `2` to line `1`, spending the single-occurrence
    eligible location twice.
    Both fail with `invalid_input` before `begin` or `finish` is called, leaving no pending
    claim or committed receipt in the in-memory store.

## Limitations

- **Synthetic data only**: findings, diff snapshots, and decisions come from synthetic
  inputs and `runMockReview`. No live provider, repository snapshot, or GitHub write is
  executed.
- **In-memory store only**: Postgres transactions, row-level security, migrations, lease
  expiration, and the database receipt builder in `packages/db/src/evaluation-store.ts`
  are not executed.
- **Unmeasured metrics**: `timeToFirstReview` and `costPerPr` remain `null` with status
  `not_measured`.
