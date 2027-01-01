# Loop batch capacity crossings corpus

Version 1 is the synthetic fixture at
[`fixtures/evaluation/batch-capacity-crossings-corpus-v1/corpus.json`](../../fixtures/evaluation/batch-capacity-crossings-corpus-v1/corpus.json).
The replay calls the existing `compareLoopBatchCapacity` helper with complete,
matched repeated sites, explicit call budgets, and hand-labeled workload outcomes.
The paired cases have the same capacity loss of 6 items but different starting
headroom: 24 items fits exactly after the reduction, while 25 items is one item
over. Other cases cover a smaller batch with unchanged calls, an already-over
workload that does not newly cross, measured zero versus a missing workload, and
exact capacity and spare-item strings above `Number.MAX_SAFE_INTEGER`.

Run the focused local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/batch-capacity-crossings-corpus.test.ts
```

The test checks every expected arithmetic string and call count against the
helper, then scores only `newlyExceedsBudget: true` observations one to one by
case, function identity, and site identity. The seeded crossing has 1 true
positive and 0 false positives; the one hand-labeled crossing gives precision
`1 / (1 + 0) = 1.00` and recall `1 / (1 + 0) = 1.00`. Three clean cases and one
unknown case are outside the positive-label recall denominator; the missing
workload remains `null`, while a measured zero is evaluated and does not exceed
the budget. A deliberately changed expected case identity produces 0 true
positives, 1 false positive, and 1 false negative.

These are local synthetic classification scores for supplied inputs. The helper
is not changed; no external dataset, quality floor, CI gate, or live workload
measurement is included.
