# dbt test limit reachability corpus v1

Run the local evaluation from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/test-limit-reachability-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Cases and count enumeration

`fixtures/evaluation/test-limit-reachability-corpus-v1/corpus.json` records five
seeded and eight clean cases labeled by hand before replay. The suite builds
normalized before and after inventories for `compareDbtTestRowLimits`. Each
retained test directly references its classified model and the shared source
`source.shop.raw.orders`. The sales and audit packages each have an `orders`
model and a `duplicates` test with the same predicate and limits.

The suite independently evaluates each predicate at every integer count from
zero through the cap on each side. For an unlimited side it stops at the
threshold plus one because all larger counts give the same result for these
six comparisons. A seed needs at least one failing count before the change
and none after an explicit cap. For example, a cap of two prevents `> 2`
while two still satisfies `>= 2` and `= 2`. A zero cap prevents `!= 0` but
allows `= 0`. Removing a cap or tightening one that already prevented failure
is clean.

The suite checks the hand labels against this enumeration before replay.
A separate generated set covers all 600 combinations of six comparisons
(`>`, `>=`, `=`, `!=`, `<`, `<=`), thresholds zero through three, and five
limits on each side (zero through three or unlimited).

Two unassessed cases require no findings and an exact diagnostic with model
and test IDs. A custom calculation after the change gives
`custom-failure-calculation`. An unknown prior limit gives `unknown-limit`.
Both cases stay outside the scores.

## Local results

Each observation consumes at most one matching label. The full finding includes
the code, model and test IDs, comparator, threshold, cap, previous limit and
`model_inferred` evidence level. Precision divides matches by observations.
Recall divides matches by expected findings. An empty denominator yields `null`.

| Replay                                     | Matches | Extras | Misses | Precision | Recall |
| ------------------------------------------ | ------: | -----: | -----: | --------: | -----: |
| Hand labels                                |       5 |      0 |      0 |       5/5 |    5/5 |
| Generated cases                            |      56 |      0 |      0 |     56/56 |  56/56 |
| Swap model IDs on the two duplicate checks |       3 |      2 |      2 |       3/5 |    3/5 |
| Swap test IDs on the same checks           |       3 |      2 |      2 |       3/5 |    3/5 |
| Repeat one observation                     |       5 |      1 |      0 |       5/6 |    5/5 |

The last three rows deliberately alter copies of the hand-labeled replay
output. The two swaps preserve the finding count and change only attribution.

## Limits

This [row limit comparison](../architecture/dbt-test-row-limit.md) assumes
normalized limits, fixed count predicates and supplied classifications. The
replay uses synthetic inputs and runs no dbt, SQL or warehouse queries.
It cannot establish real test outcomes or measure the full DataSteward agent.
The external evaluation corpus, owner decision on a quality floor and
manifest or prompt regression gate remain separate work.
