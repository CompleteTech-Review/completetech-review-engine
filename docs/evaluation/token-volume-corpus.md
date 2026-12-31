# CostWise token volume corpus v1

The [11 synthetic PRs](../../fixtures/evaluation/token-volume-corpus-v1/corpus.json)
exercise the [offline token volume envelope](../architecture/token-cost-volume-envelope.md).
The [hand-calculated labels](../../fixtures/evaluation/token-volume-corpus-v1/expected.json)
give exact added, reduced and signed net amounts in fractional minor units for
both bounds. Each label also identifies missing prices and classifies each
reported currency.

## Local results

Nine complete PRs yielded 12 case and currency pairs. Four had a strictly
positive lower net bound. The replay matched all four once each, with no false
positives or misses. **Precision was 4/4 (100%) and recall was 4/4 (100%).**

| Classification      | Rule for complete evidence      | Pairs |
| ------------------- | ------------------------------- | ----: |
| Guaranteed increase | Lower net > 0                   |     4 |
| Possible increase   | Lower net ≤ 0 and upper net > 0 |     2 |
| Non-increase        | Upper net ≤ 0                   |     6 |

Only guaranteed increases count as positives. A prediction must match both
the case ID and the currency. A duplicate counts as a false positive.
`seeded-mixed` contributed USD, `seeded-split` contributed EUR despite a USD
reduction, and `seeded-fixed` contributed both currencies.

Two more PRs lacked a price for `synthetic-index` revision `v2`. The replay
checked their diagnostics and excluded both from scoring. In `partial-subset`
the priced USD portion alone has a positive lower bound. In `missing-only`
there is no priced currency. Neither gives enough evidence to classify the PR.

## Checking the bounds

The [test](../../packages/evidence/test/token-volume-corpus.test.ts) enumerates
every combination of inclusive call counts within each currency. It computes
input and output changes directly from the synthetic rates on a common
`BigInt` denominator, without calling any estimator for the reference values.
It sorts the combinations by net change and checks all three amounts at the
first and last combinations against both the labels and the estimator.
For ties, ascending call counts preserve the smallest and largest volumes.

In `seeded-mixed`, each reply adds 5/6 and reduces 2/6. Each lookup adds
3/10 and reduces 4/10. Of the 12 combinations, the two extremes use opposite
ends of the call ranges.

| Bound | Replies | Lookups | Added | Reduced |  Net |
| ----- | ------: | ------: | ----: | ------: | ---: |
| Lower |       1 |       4 | 61/30 |   29/15 | 1/10 |
| Upper |       3 |       1 |  14/5 |     7/5 |  7/5 |

Allowing six lookups in `possible-crossing` drops the lower net to −1/10.
Checking only all-minimum and all-maximum calls would miss that negative
outcome. In `possible-zero-lower`, zero calls make the lower net exactly zero.
The clean PRs check fixed cancellation and an upper net of zero. Removing one
token in each corrected PR eliminates the guaranteed increase. The fixed USD
batch in `seeded-fixed` retains a 1/5 increase even though its token counts
exceed JavaScript's safe integer range.

## Replay

From the repository root, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/token-volume-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This local measurement assumes independent call ranges and synthetic rates.
It uses no external services and provides no billing guidance. It evaluates
only the arithmetic at the `static_tool` evidence level. The external corpus
and harness replay for #583, the owner's quality target decision in #413 and
any manifest or prompt regression gate remain open.
