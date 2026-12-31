# ModelGuard tuple nullability corpus v1

The [hand-labeled corpus](../../fixtures/evaluation/tuple-null-position-corpus-v1/corpus.json)
tests [`compareModelTuplePositionNullability`](../architecture/model-tuple-position-nullability.md)
on synthetic Draft 2020-12 schema pairs. Run the offline replay from the repository
root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/tuple-null-position-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Each of the four seeded revisions moves `null` between retained positions while
keeping the same total number of nullable slots. The six labels identify the
positions that lost `null`. They cover adjacent strings, nested pairs with the same
inner index, tuples under numeric property names, and an object inside a tuple.
The labels were written before replay.

Five clean controls cover union reordering, newly nullable positions, loss of
`null` on a numeric object property, a changed primitive and a removed tail slot.
Clean means no removal at a retained tuple slot of the same primitive type.
Two other pairs change a primitive to a tuple or introduce `anyOf`. Each must
return only one `inconclusive` diagnostic, even when a sibling appears to lose
`null`. Both pairs are excluded from scoring.

## Local results

Each observation consumes at most one label with the same case ID, diagnostic
code and ordered path of typed segments. Precision divides matches by observations.
Recall divides matches by expected removals.

| Replay                                        | True positives | False positives | False negatives | Precision | Recall |
| --------------------------------------------- | -------------: | --------------: | --------------: | --------: | -----: |
| Nine supported pairs                          |              6 |               0 |               0 |      1.00 |   1.00 |
| Swap `["0"][1]` and `[0][1]` between cases    |              4 |               2 |               2 |       4/6 |    4/6 |
| Report slot 0 twice in place of slots 0 and 3 |              5 |               1 |               1 |       5/6 |    5/6 |
| Append a duplicate observation                |              6 |               1 |               0 |       6/7 |   1.00 |

The last three rows deliberately alter observations after replay. The swap
preserves the counts and the flattened path `0.1`, so it tests whether the scorer
distinguishes property names from tuple indices.

All results and diagnostics remain `model_inferred`. This small local replay
measures only the comparator on decoded schemas. It makes no provider calls and
establishes no runtime validation or agent-wide quality result. The external
evaluation corpus, quality floor and regression gate are unchanged.
