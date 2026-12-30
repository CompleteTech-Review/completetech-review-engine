# PerfLens data access corpus v1

`fixtures/evaluation/data-access-corpus-v1/corpus.json` contains fictional,
hand-labeled before and after observations for `compareLoopDataAccess` and
`compareLoopQueryBatching`. Labels are authored in the fixture independently of
the replay result. The Vitest replay requires exact case coverage and labels,
and compares each case once by its case identity. A deliberately changed label
must change the score.

The data access cases cover a new repeated query, an existing site becoming
repeated, a stable site moved to another line, a corrected head where repetition
was removed, and an incomplete inventory. Query batching covers a smaller batch
crossing a request boundary, a smaller batch that leaves request count unchanged,
a missing item count, and an incomplete inventory. The first batching case uses
11 items: batch size 6 calculates 2 calls and batch size 5 calculates 3. This
arithmetic is checked separately from the stable function and site identity used
to pair observations.

| Comparator          | True positives | Predicted findings | Labeled findings | Precision | Recall | Unavailable cases |
| ------------------- | -------------: | -----------------: | ---------------: | --------: | -----: | ----------------: |
| Loop data access    |              3 |                  3 |                3 |      1.00 |   1.00 |                 1 |
| Loop query batching |              1 |                  1 |                1 |      1.00 |   1.00 |                 2 |

Unavailable cases are reported separately and excluded from precision and recall.
Clean cases are not findings. These are scores on this small synthetic corpus,
not a quality floor or CI policy. Every result remains `model_inferred`; projected
request counts are arithmetic for the supplied item count and batch sizes and do
not establish measured latency or any latency increase.

Run the replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/data-access-corpus.test.ts
```
