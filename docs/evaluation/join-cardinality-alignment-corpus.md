# PerfLens join cardinality alignment corpus v1

The [synthetic fixture](../../fixtures/evaluation/join-cardinality-alignment-corpus-v1/corpus.json)
supplies paired snapshots to [`compareLoopQueryJoinExpansion`](../architecture/loop-query-join-expansion.md).
Each site references a pair of sibling joins. The three positions in each
cardinality array refer to the same three parents.

| Population | Items   | Tags    | Joined rows by parent | Total |
| ---------- | ------- | ------- | --------------------- | ----- |
| Apart      | 4, 0, 0 | 0, 3, 0 | 4, 3, 1               | 8     |
| Together   | 4, 0, 0 | 3, 0, 0 | 12, 1, 1              | 14    |

Both populations have four items and three tags. Aligning the peaks adds six
rows. To check the stored labels independently, the suite assigns child indices
within each parent and enumerates every pair. An empty side supplies one
`null` placeholder. A parent with two empty sides contributes one tuple and
zero children to either collection.

The two mirrored cases put this increase at either `main` or `backup` while
the other site stays unchanged. Even the source locations match. Scoring the
backup result against the main label gives zero true positives, one false
positive and one miss despite identical aggregate growth. A third case has two
functions sharing a site name. One has a one-to-one profile join. A duplicate
prediction earns credit only once.

## Local replay

Run from the repository root with one worker.

```sh
pnpm --filter @ctr/evidence exec vitest run test/join-cardinality-alignment-corpus.test.ts --maxWorkers=1 --reporter=verbose --silent=false
```

The suite checks status and matches whole diagnostics one to one within each
case, including function and site identities, locations, joined counts,
individual collection totals, code and evidence level. Reordering sites,
siblings or parents consistently across siblings preserves the result.
Replays with reordered inputs do not add observations to the score.

Of ten cases, six were complete. Three were clean controls covering separated
peaks, a change confined to a one-to-one side and a changed site identity.
Inner, right and full joins and unknown correlation each yielded one
inconclusive case, excluded from both denominators.

| Metric    | Local result                                                        |
| --------- | ------------------------------------------------------------------- |
| Precision | 4 true positives / 4 predicted increases = 1.00 (0 false positives) |
| Recall    | 4 true positives / 4 labeled increases = 1.00 (0 misses)            |

These results cover only synthetic, caller-supplied observations with
`model_inferred` evidence. They measure neither query latency nor live PerfLens
performance. The external corpus, quality floors and release gates are unchanged.
