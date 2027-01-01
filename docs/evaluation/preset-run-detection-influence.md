# How each run affects pooled detection metrics

`presetRunDetectionInfluence(inputs)` in
`packages/evaluation/src/preset-run-detection-influence.ts` accepts the same
receipt and independently trusted configuration pairs as
[`groupedReceiptReport`](grouped-receipt-report.md). The caller supplies trusted
receipts from one tenant. This offline helper makes no storage or provider calls.

Groups preserve the corpus digest and exact agent, preset, and model names and
versions used by `groupedReceiptReport`; timeout variants can share a group. Each
run row retains its `configurationDigest`. Distinct completed runs are listed in
run ID order. Exact duplicate receipts count once, conflicting replays are
rejected, and stopped or otherwise incomplete runs do not contribute metrics.

For each completed run, the report includes ordinary true positives, false
positives, and false negatives. `withoutRun` subtracts those counts from the
group's pooled counts, then recomputes precision and recall from the remaining
pooled counts. Precision is true positives divided by true plus false positives;
recall is true positives divided by true positives plus false negatives. A zero
denominator is represented by `null`. An empty remainder therefore has null
precision and recall. Run percentages are not averaged: unequal run sizes must
contribute in proportion to their finding counts.

The comparison describes only the supplied evidence. It does not establish a
production quality threshold or alter policy.

## Offline check

The dedicated suite verifies each omission against a fresh `groupedReceiptReport`
regrouping, as well as unequal run sizes, stopped runs, duplicate and conflicting
receipts, exact version groups, empty remainders, and a case where averaging
per-run percentages reverses the pooled comparison.

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-run-detection-influence.test.ts
```
