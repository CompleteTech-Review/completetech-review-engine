# PerfLens query partition rounding corpus v1

The [eight synthetic PRs](../../fixtures/evaluation/partition-rounding-v1/corpus.json)
exercise the internal `compareLoopQueryPartitionBatches` entry point. Each complete
case holds useful item counts constant at each matched query site. Independent
partitions cannot share a request, so the [comparison](../architecture/query-chunk-tail-cost.md)
rounds up each partition's item count divided by its batch size before adding the
calls. For example, splitting 20 items into `[1, 1, 1, 1, 16]` at batch size 10
takes four single-item requests and two more for the remaining 16 items.

| Synthetic PR                 | Hand-labeled outcome                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `near-empty-groups`          | Products rise from 2 to 6 calls.                                                                                            |
| `two-split-sites`            | Invoice items rise from 3 to 4 calls and taxes from 4 to 7 after both sites move.                                           |
| `unchanged-pr-total`         | Open orders rise from 2 to 3 calls. Past orders fall from 3 to 2, keeping the PR total at 5. Only open orders qualify.      |
| `exact-multiples`            | Clean. Splitting 30 into 0, 20 and 10 at batch size 10 keeps 3 calls.                                                       |
| `larger-batch-offsets-split` | Clean. Splitting 24 into 9, 8 and 7 would take 6 calls at batch size 6. Raising it to 10 reduces the original 4 calls to 3. |
| `unchanged-site-calls`       | Clean. Splitting 17 into 8 and 9 at batch size 10 still takes 2 calls.                                                      |
| `unequal-demand`             | Inconclusive. The site now needs 21 items instead of 20.                                                                    |
| `unknown-partition`          | Inconclusive. The known groups sum to 20, but one count is unknown.                                                         |

## Focused replay

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/partition-rounding-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest checks the case inventory and each complete return value against independent
hand-written labels, including the validator version, status, evidence level and
ordered diagnostics. A match requires the exact function and site identities,
function name, diagnostic code, evidence level and both revisions' file, line,
item total and rounded call count. Each label can match once within its own PR.

The six complete PRs yielded **4 true positives, 0 false positives and 0 misses**.
Precision was **4/4 = 1.00** and recall was **4/4 = 1.00**. The three clean PRs
can contribute false positives. The two inconclusive PRs require an explicit
`inconclusive` diagnostic and stay outside both denominators.

Duplicating a result lowers precision to 4/5. Dropping one lowers recall to 3/4.
Replacing one site's result with a duplicate of the other lowers both to 3/4,
as does moving a correct result to another PR.

## Limits

The replay measures `model_inferred` arithmetic on supplied snapshots. It assumes
stable identities and independent groups. It does not verify extraction, execute
queries, measure latency or evaluate the full PerfLens agent. The external corpus,
owner-set quality floor and manifest or prompt regression gate remain unchanged.
