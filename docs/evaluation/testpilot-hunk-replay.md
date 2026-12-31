# TestPilot hunk attribution replay

[`testpilot-hunk-replay-v1`](../../fixtures/evaluation/testpilot-hunk-replay-v1/corpus.json)
is an independently labeled synthetic corpus for `buildTestpilotHunkAttribution`,
exercised by
[`packages/evidence/test/testpilot-hunk-replay.test.ts`](../../packages/evidence/test/testpilot-hunk-replay.test.ts).

## Corpus structure

Both cases use the same repository and identical hunk boundaries across two files:

- `src/checkout.ts` defines adjacent hunks `hunk-left` (lines 10–12) and
  `hunk-right` (lines 13–15) with distinct IDs, plus an uncovered hunk
  `hunk-uncovered` (lines 20–21).
- `src/invoice.ts` reuses the IDs `hunk-left` (lines 10–11) and `hunk-uncovered`
  (line 30) in a separate file to verify file-scoped hunk identities.

In `adjacent-hunks-initial` (head `1111...`), `test-span-both` crosses the
adjacent boundary (lines 11–14 of `src/checkout.ts` and line 10 of
`src/invoice.ts`), while `test-single-line` overlaps only one changed line
(line 12 of `src/checkout.ts`). Both `hunk-uncovered` hunks remain uncovered.

In `adjacent-hunks-corrected` (head `2222...`), the hunk boundaries are unchanged
and a corrected per-test coverage report covers the remaining lines, including
the previously uncovered hunks via `test-uncovered-fix`.

## Local replay results

The replay asserts every hunk's `changedLines`, `coveredLines`, and sorted
`testIds`, per-file totals, summary totals, and one-to-one multiset matching on
`(path, hunkId, testId)` associations:

| Case                       | True positives | Extras | Misses | Precision | Recall |
| -------------------------- | -------------- | ------ | ------ | --------- | ------ |
| `adjacent-hunks-initial`   | 4              | 0      | 0      | 1.00      | 1.00   |
| `adjacent-hunks-corrected` | 6              | 0      | 0      | 1.00      | 1.00   |
| Total                      | 10             | 0      | 0      | 1.00      | 1.00   |

Shifting `test-single-line` from `src/checkout.ts` `hunk-left` across the adjacent
boundary to `hunk-right` yields 3 true positives, 1 extra, and 1 miss (precision
0.75, recall 0.75). Duplicating an identical association yields 4 true positives,
1 extra, and 0 misses (precision 0.80, recall 1.00).

## Scope and limits

This is offline, synthetic evaluation evidence. It does not execute customer
tests, change coverage policy, modify `buildTestpilotHunkAttribution`, invoke
models, or establish live GitHub or CI check-run verdicts. The recorded local
precision and recall are not an owner-approved per-agent evaluation floor for
issue #433; external corpus acceptance in `completetech-review-evals`, live
replay integration, and regression gating remain open for their owners.
