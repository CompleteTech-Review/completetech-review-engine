# CostWise pricing scenario corpus v1

`pricing-scenario-corpus-v1` is a hand-labeled synthetic workload in
[`fixtures/evaluation/pricing-scenario-corpus-v1/corpus.json`](../../fixtures/evaluation/pricing-scenario-corpus-v1/corpus.json).
The focused replay calls `estimateTokenScenarios` on the same projection snapshot
under `rates-v1` and `rates-v2`. Its models include costs that move in opposite
directions, an unchanged rate, separate currencies, denominators 2, 3, 5, 7 and
11, and a token count of `9007199254740993`, above JavaScript's safe integer
limit. `missing-second-price` has a price only in the first revision;
`currency-switch` changes from GBP to JPY.

The expected totals were calculated from the fixture quantities and rates before
replay using exact fractions and reduced to lowest terms. Revision one totals
are USD `3002399751580343` (four estimates), EUR `13/3` (two estimates), and GBP `5`
(one estimate). Revision two totals are USD `9007199254741070/7` (four
estimates), GBP `2/5` (one estimate), and JPY `2` (one estimate). Reduced totals
are zero in every currency. The exact-total assertions are independent of the
coverage assertions: the comparison is partial, revision one's totals are
complete, and revision two's totals are partial with one missing price.

The two named diagnostic sets score independently: `missing-price` has 1 true
positive, 0 extras and 0 misses; `currency-mismatch` has 2 true positives, 0
extras and 0 misses. Across both sets there are 3 true positives, 0 extras and
0 misses, for precision 1 (`3/3`) and recall 1 (`3/3`). A replay assertion
changes the missing-price model label and verifies that the score falls to
precision 0 and recall 0. Reversing the scenario order preserves each revision's
quantities and totals while reversing the diagnostic revision attribution.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/pricing-scenario-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This measures only exact estimator behavior on the listed synthetic fixture. It
does not use external pricing, billing data, or real spend; it establishes no
production accuracy or quality floor.
