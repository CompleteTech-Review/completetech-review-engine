# Queue capacity limit corpus v1

`fixtures/evaluation/queue-capacity-limit-corpus-v1/corpus.json` contains fictional
normalized settings and separately supplied finite limits. It covers same-named
queues in distinct scopes at the exact limit and one unit over, an unbounded queue,
a repaired revision at the limit, an unknown capacity, a missing setting, and a
genuine finite excess. Every scored observation label is authored from the fixture
inputs and records scope, name, revision, code, source file, line and
`model_inferred` evidence.

The test matches observations one to one within each case across all of those
fields. A wrong scope label creates a false positive and a miss; a duplicate
observation adds a false positive. Reversing settings while retaining the limit
order leaves attribution unchanged. Unit incompatibility and mixed revisions are
rejected in separate input checks and are excluded from scoring. The corpus score
is 5 true positives, 0 false positives and 0 misses: precision 1.0 and recall 1.0.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/review exec vitest run test/queue-capacity-limit-corpus.test.ts --maxWorkers=1
```

This is a small deterministic offline regression corpus for the existing
`reviewQueueCapacity` comparison. It does not estimate model or production
detector quality, set a quality floor, change CI policy, parse queue configuration,
verify a live service, or establish that caller-supplied revisions and locations
are authentic. The evidence remains `model_inferred`.
