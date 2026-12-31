# Receipt-filtered edit replay

`packages/review/test/receipt-filtered-edit-replay.test.ts` is an offline publisher
regression suite covering overlapping line edits after a push. It composes
`projectPostedFingerprintHistory` and `planReviewWithPostedFingerprints` without changing
policy, live posting, or receipt storage.

## Scenarios covered

- **Receipt projection and deduplication:** Confirmed inline receipts from head 1 are
  projected into `PostedFingerprintHistory` once despite exact replay and a second receipt
  ID carrying the same fingerprint.
- **Non-suppressing controls:** Summary-only confirmed, planned inline, and definitively
  failed inline receipts do not suppress eligible findings on head 2.
- **Budget and overlap protection:** Two higher-ranked suppressed findings on head 2
  (one overlapping `src/primary.ts:2-3`, one at `src/primary.ts:5`) are routed to
  `summaryFindingIds` and cannot consume inline slots or displace fresh edits under
  `maxInlineComments: 4`.
- **Adjacent fresh edits:** Fresh edits on `src/primary.ts:2` and `src/primary.ts:3`
  both remain inline, serialize as non-overlapping suggestion blocks, and apply cleanly.
- **Syntax rejection fallback:** A fresh finding on `src/primary.ts:4` whose proposed
  replacement fails TypeScript syntax screening stays inline as an ordinary comment with
  no suggestion block and is still counted in `postedOnSuccess`.
- **Cross-file same-line isolation:** A fresh edit on `src/secondary.ts:2` (same line
  number as `src/primary.ts:2`) is applied only to `src/secondary.ts`.
- **Unfiltered control:** Re-planning head 2 with empty history proves the two suppressed
  blocker findings would otherwise consume 2 of the 4 inline slots and push the ordinary
  comment and secondary-file edit into the summary.
- **Fail-closed checks:** Incomplete, ambiguous, and conflicting receipt batches block
  projection, and a mismatched tenant scope throws in `planReviewWithPostedFingerprints`.

## Synthetic receipts

All receipt observations in the suite are synthetic, caller-supplied test fixtures:

- `receipt-h1-alpha` (replayed identically) — confirmed inline receipt for
  `fp-suppressed-alpha`.
- `receipt-h1-syntax-1` and `receipt-h1-syntax-2` — duplicate confirmed inline receipts
  for `fp-suppressed-syntax`.
- `receipt-h1-summary` — confirmed summary-only receipt for `fp-fresh-beta` (must not
  suppress).
- `receipt-h1-planned` — planned inline receipt for `fp-fresh-gamma` (must not suppress).
- `receipt-h1-failed` — definitively failed inline receipt for `fp-fresh-secondary-beta`
  (must not suppress).

No GitHub API calls, durable receipt store, or live writer are involved. Authoritative
reviewed-commit capture, live head re-checks before writes (#396), and durable PR-scoped
receipts with reconciliation (#397) remain open outside this offline regression suite.
