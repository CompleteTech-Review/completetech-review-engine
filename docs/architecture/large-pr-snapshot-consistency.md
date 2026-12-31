# Offline large PR snapshot consistency

<!-- ctr-key: CTR-E07-F04-T03 -->

`executeOfflineLargePrReview` in `packages/review/src/large-pr-offline.ts` must
base threshold selection, summary totals, and full mock review execution on the
same file observations.

Previously, the helper read `snapshot.headSha`, `snapshot.files`, and numeric
file properties more than once:

- The count loop checked and then summed `file.additions` and `file.deletions`
  via separate property reads.
- Summary mode read `snapshot.files.length` after the count loop finished.
- Full mode iterated `snapshot.files` again to read `filename` and `content`.
- `for..of` treated sparse array holes as `undefined` rather than explicitly
  rejecting sparse inventories.
- Cumulative overflow in `additions + deletions` was only computed after the
  loop ended.

The offline helper now captures a single observation before any mode selection
or dispatch:

1. Read `snapshot.headSha` and `review.headSha` once, validate the 40-character
   lowercase hex SHA format, and require both to match.
2. Read `snapshot.files` once, require an array with a safe nonnegative length,
   and iterate by index with an own-property check so sparse holes fail before
   dispatch.
3. For each entry, require a non-null object and read `filename`, `additions`,
   `deletions`, and `content` once into local variables.
4. Reject empty or duplicate filenames, negative or non-integer counts,
   cumulative overflow in `additions`, `deletions`, or `additions + deletions`,
   and content values that are neither `string` nor `null`.
5. Keep `null` content valid for `summary-only` responses (which stay marked
   `requiredReview: 'incomplete'`), and fail `full` execution with
   `Snapshot content unavailable` before calling `runMockReview`.
6. Pass the captured `headSha` and captured `{ path, content }` list to
   `runMockReview` without revisiting `snapshot` or its file list.

Exact-threshold selection, same-head trigger rules, authorization boundaries,
quoting, and production policy are unchanged. Refs #774.
