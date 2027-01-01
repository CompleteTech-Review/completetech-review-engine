# CostWise token price and volume corpus v1

[The offline corpus](../../fixtures/evaluation/token-price-volume-corpus-v1/corpus.json)
replays seven synthetic pairs in one call to
[`splitTokenEstimateAttribution`](../architecture/token-estimate-attribution-split.md).
All pairs share one caller-supplied inventory for the same model. The five scored
pairs have the following costs in USD minor units.

| Case                   | What changes                                                 | Before | After |   Net |
| ---------------------- | ------------------------------------------------------------ | -----: | ----: | ----: |
| `price-rise-offset`    | Both prices double and both counts halve                     |      6 |     6 |     0 |
| `opposing-directions`  | Input count and price rise while output count and price fall |      6 |  33/7 |  −9/7 |
| `unequal-denominators` | Counts rise and the rate denominator changes from 3 to 7     |   10/3 |  31/7 | 23/21 |
| `unchanged-counts`     | Only prices change, in opposite directions                   |   11/7 |   5/3 |  2/21 |
| `zero-volume`          | Both counts stay at zero across a price change               |      0 |     0 |     0 |

The labels were calculated by hand. Each volume effect uses the old price
times the count change. Each rate effect uses the new count times the price
change. For example, in `price-rise-offset`, the input effects are −5/3 and
+5/3. Both matter even though their sum is zero.

The independent `combined` label comes from subtracting the before cost at
old prices from the after cost at new prices. The suite checks both endpoint
costs directly from counts and rates. It uses integer cross multiplication to
verify that volume plus rate equals each side's total and that the two totals
sum to the labeled net.

## Replay results

The suite requires the exact set of unique case IDs. Each match consumes one
label and requires the same ID, model and revision bindings, currencies, rate
denominators and all seven reduced signed fractions, including canonical `0/1`.
The five scored comparisons yielded **5 true positives, 0 extras and 0 misses**
for **precision 1 and recall 1**.

Two pairs had unavailable evidence. The absent r5 price in `missing-revision`
produced `missing-price`, and the USD to EUR pair in `incompatible-currency`
produced `incompatible-currency`. Neither emitted a comparison. Scored
separately by ID and code, the diagnostics yielded 2 matches, 0 extras and
0 misses (precision 1, recall 1).

Swapping the input volume and rate effects in `price-rise-offset` kept the
net unchanged but yielded 1 miss and 1 extra (precision 0, recall 0).
Repeating a correct comparison yielded 1 match and 1 extra. Reversing the
rate and pair lists preserved the report. The suite also checks that the
caller inputs remain unchanged.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/token-price-volume-corpus.test.ts --maxWorkers=1
```

These results cover synthetic arithmetic at the `static_tool` evidence level.
They do not validate live prices, actual spend or agent quality. Production
code, external datasets, CI gates and quality floors are unchanged.
