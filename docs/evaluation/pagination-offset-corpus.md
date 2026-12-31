# Pagination offset corpus v1

`fixtures/evaluation/pagination-offset-corpus-v1/corpus.json` is a versioned
synthetic evaluation corpus for `compareLoopQueryOffsetWork` in `@ctr/evidence`.
It compares caller-normalized repeated pagination plans using offline inputs
only; it does not execute queries, inspect source code, contact external
services, or set a release floor.

## Coverage and independent labels

Small nested loops are enumerated directly in
`packages/evidence/test/pagination-offset-corpus.test.ts` (without reusing the
comparator's closed-form arithmetic series) to confirm every labeled row total,
skip count, and skipped-row delta:

- **Measured positives (3 site labels across 2 cases)**
  - `nested-loop-offset-growth-pair`: two sites inside `fn-report` that both
    request `120` rows before and after:
    - `list-orders`: `[2, 3]` × `pageSize 20` (`0..100`, `300` skips) to
      `[3, 4]` × `pageSize 10` (`0..110`, `660` skips) — delta `360`.
    - `list-invoices`: `[2, 2]` × `pageSize 30` (`0..90`, `180` skips) to
      `[2, 3]` × `pageSize 20` (`10..110`, `360` skips) — delta `180`.
  - `shifted-start-offset-growth`: `fn-catalog` / `fetch-products` requests
    `40` rows before and after (`[2, 2]` × `pageSize 10`) while shifting
    `startOffset` from `0` (`60` skips) to `15` (`120` skips) — delta `60`.
- **Measured negatives (2 cases)**
  - `zero-iterations-clean`: nested loops with a zero bound execute zero
    iterations before and after (`0` rows, `0` skips).
  - `unchanged-offset-clean`: identical `[2, 3]` offset schedules (`90` rows,
    `225` skips before and after).
- **Excluded cases (3 cases, reported separately from measured negatives)**
  - `non-offset-cursor-excluded`: `incomparable-strategy` /
    `non-offset-strategy` (offset to cursor pagination).
  - `differing-requested-totals-excluded`: `incomparable-strategy` /
    `requested-row-count-changed` (`40` rows vs `80` rows).
  - `unresolved-loop-bound-excluded`: `missing-bounds` / `missing-loop-bound`
    (inner loop bound becomes `null`).

## Local scoring

Growth is matched one to one by `(caseId, functionIdentity, siteIdentity,
skippedRowDelta)`:

| Metric             | Value |
| ------------------ | ----- |
| True positives     | 3     |
| False positives    | 0     |
| False negatives    | 0     |
| Precision          | 1.00  |
| Recall             | 1.00  |
| Measured negatives | 2     |
| Excluded cases     | 3     |

Exchanging the expected labels for `list-orders` and `list-invoices` (both with
`120` total requested rows) produces `1` true positive, `2` false positives, and
`2` false negatives (precision `0.33`, recall `0.33`), confirming that scoring
binds each skipped-row delta to its exact site identity. Corrupting a single
delta produces `2` true positives, `1` false positive, and `1` false negative.
Reversing input site order leaves the scored output unchanged.

## Command and limits

```bash
pnpm --filter @ctr/evidence exec vitest run test/pagination-offset-corpus.test.ts --maxWorkers=1
```

These metrics describe only this fixed synthetic corpus. They do not measure
real database query latency, live agent behavior, or a production evaluation
floor for issue #525 (PerfLens). Comparator unit coverage remains in
`packages/evidence/test/loop-query-offset-work.test.ts`.
