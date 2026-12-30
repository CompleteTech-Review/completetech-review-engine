# Receipt history budget replay

This offline integration test combines `projectPostedFingerprintHistory` with
`planReviewWithPostedFingerprints` across three successive heads under a tight
inline budget (`maxInlineComments: 2`), using pinned synthetic diffs, synthetic
receipt observations, and zero external writes (`writes: []`).

Test file: `packages/review/test/receipt-history-budget-replay.test.ts`.

## What it proves

- **Three-head suppression and slot refill:** Starting with five eligible findings
  (including a repeated `fp-alpha` fingerprint), only the confirmed subset of
  planned inline posts is projected into history before the next head is planned.
  - Head 1 (empty history) selects `['alpha-first', 'beta']` inline with
    `postedOnSuccess: ['fp-alpha', 'fp-beta']`, leaving `['alpha-dup', 'gamma', 'delta']`
    in the summary.
  - After confirming only `fp-alpha` (with `fp-beta` definitively failed, `fp-gamma`
    planned, and `fp-delta` summary-only), Head 2 suppresses both `fp-alpha`
    occurrences to the summary, keeps `beta` eligible, and fills the freed slot
    with `gamma` (`inlineFindingIds: ['beta', 'gamma']`,
    `postedOnSuccess: ['fp-beta', 'fp-gamma']`).
  - After confirming only `fp-beta` (leaving `fp-gamma` planned), Head 3 suppresses
    `alpha-first`, `alpha-dup`, and `beta` to the summary and selects
    `['gamma', 'delta']` inline (`postedOnSuccess: ['fp-gamma', 'fp-delta']`).
- **Receipt replay tolerance:** Reordering and duplicating identical receipt IDs
  before projection produces deduplicated history without dropping confirmed
  fingerprints or mutating caller inputs.
- **Summary visibility and exact counts:** Every suppressed and unbudgeted
  occurrence stays present in both `noiseBudget.summaryFindingIds` and the
  composed review body, with exact `total`, `inline`, and `summaryOnly` counts.
- **Planned/failed/summary exclusion:** `planned`, definitively `failed`, and
  confirmed `summary` observations add no fingerprints to history, so those
  findings remain eligible on later heads.
- **Blocked handoff:** Incomplete batches (`complete: false`), `ambiguous`
  observations, conflicting duplicate receipt IDs, and out-of-scope observations
  return `{ status: 'blocked', reason }` with no `history` payload to feed into
  the planner.
- **No side effects or implicit confirmation:** `planReviewWithPostedFingerprints`
  returns `writes: []` and leaves projected history unchanged; when diff context
  is missing, `postedOnSuccess` is empty.

## What this does not introduce or prove

- No durable receipt storage, database schema, or GitHub webhook ingestion.
- No new fingerprint algorithm, anchor codec rules, or version aliasing.
- No automatic retries, reconciliation of ambiguous posts, or live GitHub writes.
- Passing synthetic receipts does not prove receipt authenticity or completeness
  in production; callers must authorize the receipt source and verify batch
  completeness before projecting history.
