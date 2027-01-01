# PerfLens loop argument dependency corpus v1

[The corpus](../../fixtures/evaluation/loop-argument-dependency-corpus-v1/corpus.json)
contains nine synthetic before and after pairs for
[`compareLoopQueryParameterReuse`](../architecture/loop-query-parameter-reuse.md).
Each pair describes a query inside an outer warehouse loop and an inner product
loop. Each scenario has hand-written labels independent of comparator output.
The replay uses normalized observations only and executes no queries.

| Case ID                          | Expected result                                                                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inner-dependency-lost`          | Only the inner loop stops contributing. The warehouse ID still varies.                                                                               |
| `outer-dependency-lost`          | Only the outer loop stops contributing. The product ID still varies.                                                                                 |
| `both-dependencies-lost`         | Both arguments become constant. Expect one finding per loop at the same site.                                                                        |
| `another-argument-still-varies`  | No finding. The warehouse ID still depends on the inner loop after the product ID becomes constant.                                                  |
| `single-iteration-inner-loop`    | No finding. The inner loop can run at most once after the change.                                                                                    |
| `intervening-write`              | No finding. A write may affect the next read.                                                                                                        |
| `moved-query-sites`              | Two calls to the same query move files and change inventory order. Only `lookup` loses the inner dependency and only `fallback` loses the outer one. |
| `incomplete-before-dependencies` | Inconclusive because the earlier arguments are unknown.                                                                                              |
| `incomplete-after-dependencies`  | Inconclusive because the later arguments are unknown.                                                                                                |

## Scoring

The suite requires the exact set of unique IDs above. Within each case, each
output can consume one literal label. A match requires the same diagnostic code,
function, query, site and loop identities, function name, both file locations
and iteration bounds, and `model_inferred` evidence.

Across **seven scored cases**, including three clean controls, the replay
produced **6 true positives, 0 extras and 0 misses**. Precision was 6/6 = 1
and recall was 6/6 = 1. Both unavailable cases returned only `inconclusive`
and were excluded from both denominators.

Changing any one of the four identities in a single expected finding produces
one miss and one extra. Duplicating one loop's finding in place of the other
earns only one match. The suite also checks that inputs remain unchanged and
that reordering sites, loops and arguments in the after snapshot preserves results.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/loop-argument-dependency-corpus.test.ts --maxWorkers=1
```

These results measure the offline comparator on the synthetic cases above.
They establish neither runtime performance nor live PerfLens quality. External
datasets, CI gates and quality floors are unchanged.
