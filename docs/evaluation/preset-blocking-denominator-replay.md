# Preset blocking denominator replay

`packages/evaluation/test/preset-blocking-denominator-replay.test.ts` builds a small
synthetic cohort with the existing `scoreEvaluationCase` matching policy and feeds
its results through `groupedReceiptReport`. One clean case receives two blocking
predictions, a seeded case receives an unmatched blocker, and a correctly matched
seeded finding is advisory. The hand count is three blocking false positive findings:
two on one clean case and one on a seeded case. That makes one affected clean case,
not three; the seeded blocker stays out of the clean-case false-block numerator. This
distinguishes blocking precision from the clean-case false-block rate denominator.

The same preset is replayed in two completed runs with unequal case counts and one
incomplete run. A second preset has completed seeded cases and no blocking
predictions, so both blocking precision and false-block rate are `null`: the first
has no blocking predictions and the second has no clean cases in its denominator.
The test checks pooled counts, exact report equality after reversing the input
partition order, and the incomplete run's exclusion from completed metrics.

Run the local replay with:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/preset-blocking-denominator-replay.test.ts --maxWorkers=1
```

Evidence is limited to synthetic local recordings and exact finding labels. It
validates scoring aggregation and receipt replay behavior; it does not measure live
review quality, provider behavior, monetary cost, or production false-block rates.
