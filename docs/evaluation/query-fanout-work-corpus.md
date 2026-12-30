# Query fanout work corpus v1

The synthetic paired corpus at
`packages/evidence/test/fixtures/evaluation/query-fanout-work-corpus-v1/corpus.json`
replays `compareLoopQueryFanout` and `compareLoopQueryRowLimits` against the same
stable caller and site identities. Expected labels were authored from the fixture
inputs before replaying either comparator. The cases cover nested fanout growth,
a zero-iteration control, offsetting loop cardinalities, a shared query site in two
callers, and an unknown loop count.

Each of the six caller/site pairs has a complete before and after observation. Five
fanout pairs have known counts: one pair grows from 6 to 12, one pair grows from 2
to 4, and three remain at 0, 5, and 12. The other fanout pair has an unknown
loop count and is reported separately as unavailable. Row-limit replay has six
known pairs: two regressions and four clean controls. These are fixture counts and
normalized limits, not measurements of latency, database traffic, or runtime work.

Scoring is one to one by stable caller and site, with fanout and row-limit labels
scored independently. Fanout has 2 true positives / 2 predicted regressions =
precision 1, and 2 / 2 labeled regressions = recall 1. Row limits also have 2 / 2
predicted regressions = precision 1 and 2 / 2 labeled regressions = recall 1.
Clean controls are available for checking extra results; unknown loop evidence is
excluded from the fanout score denominator. The replay test perturbs one positive
label to demonstrate a missed regression and one clean label to demonstrate an
extra result; the resulting fanout precision and recall are each 0.5.

Run the local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/query-fanout-work-corpus.test.ts
```

All conclusions remain `model_inferred`. The corpus does not establish measured
latency, actual query execution, or database traffic, and its scores do not
establish general model quality or a production evaluation floor.
