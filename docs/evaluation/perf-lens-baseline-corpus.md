# PerfLens baseline corpus v1

The synthetic corpus in `packages/evidence/test/fixtures/evaluation/perf-lens-baseline-v1/corpus.json`
is a versioned replay set for `compareComplexity`. Its expected labels and counts
were written from the fixture scenarios independently of the comparator: a moved
function increases by 3, one function is unchanged, one decreases by 4, and two
identities are new or missing. Two different functions named `run` check that
matching by name alone would pair the wrong observations. Movement changes source
lines while retaining the hand-assigned stable identity.

Run the local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/perf-lens-baseline-corpus.test.ts
```

The measured scope is normalized cyclomatic-complexity counts in synthetic before
and after snapshots. The comparator reports signed `after - before` count deltas
only for identities present in both snapshots; new and missing identities have a
null delta and do not count as measured increases. The replay scores increase
observations by stable identity, one to one: 2 true positives / 2 predicted
increases = precision 1, and 2 true positives / 2 hand-labeled increases =
recall 1. These are corpus classification scores, not runtime or latency
measurements. Complexity deltas do not establish observed performance or predict
latency.
