# OpenAPI query reserved character contract corpus v1

The fictional pairs in
`fixtures/evaluation/query-reserved-character-contract-corpus-v1/corpus.json`
exercise `compareOpenApiQueryAllowReserved` offline. GET and POST inherit
`via` from `/trails`. Adding a GET override masks a path change, removing it
restores inheritance, and changing it alongside the path flips the methods in
opposite directions. Two clean pairs check omission against explicit `false`
and a change confined to a same-named header.

Each pair has a hand-expanded table of effective query values for both
revisions. The replay checks the declarations against the table, then compares
each revision with an isolated operation carrying the opposite value. This
makes even unchanged values observable. Only the original pairs enter scoring.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/query-reserved-character-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Across four positive and two clean pairs, one-to-one matching of full diagnostic
objects within each pair yielded 6 true positives, 0 extras and 0 misses.
Precision and recall were both 1.00. Changing one expected POST to GET duplicated
a label and yielded 1 match, 1 extra and 1 miss. A parameter reference and a
duplicate query declaration each returned only `inconclusive` and were excluded
from scoring. These local results cover the comparator's supported subset.
External evaluation, a specialist quality floor and release gates remain outside
this replay.
