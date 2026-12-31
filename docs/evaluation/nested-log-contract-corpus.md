# SignalWatch nested log contract corpus v1

This local synthetic corpus measures `compareStructuredLogNestedFields` on
evolving event contracts. The breaking revision changes a required child to
optional, changes primitive types, removes a required parent with descendants,
and repeats leaf names under separate siblings beside a literal dotted key and a
nested path. Expected labels use event, path segments and diagnostic code; the
removed subtree is labeled once at its reported root. Repaired and reordered
revisions are clean controls. Malformed and overdeep declarations are counted as
invalid inputs outside the clean comparison score.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/nested-log-contract-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires stable unique case IDs and matches each actual diagnostic to
one independently authored expected label. The synthetic breaking revision has
5 true positives, 0 extras and 0 misses, for precision 1 and recall 1. Moving one
expected path creates 1 extra and 1 miss, yielding precision 0.8 and recall 0.8.
Both clean controls produce no diagnostics; malformed and overdeep inputs each
throw `invalid input` and do not enter the score.

This is an offline synthetic evaluation of the existing comparator. It does not
use external datasets, measure production telemetry or establish a release
threshold. External corpus replay and any owner-set release floor remain open.
