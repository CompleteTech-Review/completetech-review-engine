# CostWise spend threshold crossings corpus v1

This local synthetic corpus replays versioned PR projections through the existing
internal `compareTokenSpendToCeilings` entry point. Literal labels are stored in
the fixture separately from the scorer implementation. The cases cover exact
ceiling equality, a one-thousandth minor-unit new overage, a reduction that stays
above the limit, USD and EUR with different independent limits, and a missing
rate alongside known USD spend already over its limit. The replay checks exact
fractions, currency attribution, coverage, exceeded flags, change direction,
status and aggregate counts. It never converts currencies or consults a price
feed.

The test follows the local exact-label and attribution-scoring approach used by
the AccessFirst baseline corpus at
`docs/evaluation/access-first-baseline-corpus.md`.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/spend-threshold-crossings-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 6 true positives, 0 false positives and 0 misses:
precision 1.00 and recall 1.00. Moving one otherwise correct expected result to
a different PR yields 5 true positives, 1 false positive and 1 miss, for
precision 0.83 and recall 0.83, confirming that labels retain PR attribution.

This measures exact output for five synthetic PR cases and the scorer's
attribution behavior. It does not validate real PR extraction, actual provider
prices, currency conversion, production decisions, external evaluation corpora
or a quality floor. Owner-set floors and production or external corpus work
remain unchanged and open.
