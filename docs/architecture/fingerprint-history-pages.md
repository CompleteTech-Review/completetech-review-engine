# Fingerprint history page assembly

`assemblePostedFingerprintHistoryFromPages` assembles bounded caller-supplied local receipt pages into one complete PR-scoped receipt batch before invoking `projectPostedFingerprintHistory`.

## Guarantees

- Captures top-level metadata, each page, and each observation once by array index before validation; sparse arrays and throwing getters fail closed as `invalid`.
- Enforces bounds on page count and total observation count (defaulting to `DEFAULT_MAX_RECEIPT_PAGES = 100` and `DEFAULT_MAX_RECEIPT_OBSERVATIONS = 10_000`), and blocks any page marked `truncated: true` with reason `truncated`.
- Requires an explicit nonblank common `snapshotId` across all pages; changes block with `snapshot_mismatch`.
- Requires consistent `tenantId`, `repository` (case-insensitive match, preserving original casing), `pullRequestNumber`, `algorithm`, and `anchorCodec` across all pages; mismatches block with `scope_mismatch`.
- Requires contiguous 1-based `pageNumber` values, exact `nextPageNumber` chaining across interior pages (`non_contiguous`), and an established end of collection (`nextPageNumber: null` on the last page; otherwise `incomplete`).
- Never returns partial `history` when any page is missing, truncated, mismatched, invalid, ambiguous, or conflicting.
- Preserves all conflict, ambiguity, identity, and placement rules from `projectPostedFingerprintHistory` across page boundaries: identical duplicate receipt IDs collapse, conflicting duplicates block with `conflict`, ambiguous observations block with `ambiguous`, and summary, planned, or failed entries contribute no fingerprints.

## Offline boundary

This helper is strictly offline and pure. It does not persist receipts, query databases, authenticate callers, verify snapshot authenticity against GitHub or a live #403/#972 writer, reconcile ambiguous outcomes (#402), or publish review comments. The caller remains responsible for authorizing the receipt source, supplying a complete bounded snapshot of pages, and treating `planReviewWithPostedFingerprints().postedOnSuccess` as a proposal rather than proof of publication.
