# Retry attempt timeout corpus v1

The local evaluation corpus at
`fixtures/evaluation/attempt-timeout-corpus-v1/corpus.json` replays four
hand-labeled comparisons through `compareRetryAttemptTimeoutGrowth`. Labels bind
change kind to both policy and operation identity and include the after source
revision, path and line plus normalized before and after timeout durations when
those durations are known.

The cases cover two operations sharing a policy name, finite growth after a
source move, removal of a finite bound through explicit `null`, equal values
written in different units, shorter values, and a mixed inventory where one
unchanged operation stays quiet beside an increase. Omitted timeout evidence
and an unsafe seconds-to-milliseconds conversion are labeled inconclusive; they
are not counted as confirmed increases.

Replay the corpus with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/attempt-timeout-corpus.test.ts --maxWorkers=1
```

The local replay produced 6 true positives, 0 false positives and 0 misses
(precision 1.0, recall 1.0). An intentionally incorrect operation label was
scored one to one as 0 true positives, 2 false positives and 1 miss, with
precision and recall 0. These are local synthetic corpus results; they do not
set external corpus expectations, evaluation thresholds or release gates.
