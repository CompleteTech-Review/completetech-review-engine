# Precision and recall denominators by preset

`presetPrRateDenominatorsReport({ evaluations, mappings })` adds four `buckets` to
each group in the [per-PR finding report](preset-pr-finding-rates.md). It keeps
the original PR rows, grouped metrics and unmapped counts. Groups distinguish
the corpus digest and the exact agent, preset and model versions.

The report counts each mapped PR once, after combining its completed cases.
The PR identity includes the run, trimmed lower-case repository and PR number.
Exact receipt replays count once. Incomplete runs remain listed separately.

| Bucket          | Predicted findings | Expected findings | Defined rates        |
| --------------- | ------------------ | ----------------- | -------------------- |
| `both`          | Yes                | Yes               | Precision and recall |
| `predictedOnly` | Yes                | No                | Precision is zero    |
| `expectedOnly`  | No                 | Yes               | Recall is zero       |
| `neither`       | No                 | No                | Neither              |

Each bucket reports `pullRequests`, `completedCases`, true positives (TP),
extras (FP) and misses (FN). The number of predictions (TP + FP) is
`precisionDenominator`. The number of expected findings (TP + FN) is
`recallDenominator`. Each rate divides pooled TP by its denominator. A zero
denominator gives `null`, including for empty buckets.

For example, one case with a miss and another with four extras on the same PR
put that PR in `both` with zero matches. If a second PR has two correct
predictions and no errors, the bucket has precision 2/6 and recall 2/3.
Averaging the two PR rates would give 1/2 for each and lose the difference
in finding counts.

To reproduce the [grouped receipt metrics](grouped-receipt-report.md), sum the
completed cases and TP, FP and FN across the four buckets **and** `unmapped`
before dividing. Unmapped cases contribute to group metrics without adding
a PR to any bucket. A group with no completed cases keeps `metrics: null`.

This internal helper in `packages/evaluation/src/preset-pr-rate-denominators.ts`
uses the existing receipt and mapping validation. The caller supplies trusted
receipts, independently trusted configurations and mappings for one tenant.
The helper runs offline and changes no scoring rules, thresholds or public exports.

Run the focused test from the repository root with one worker.

```sh
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-pr-rate-denominators.test.ts
```
