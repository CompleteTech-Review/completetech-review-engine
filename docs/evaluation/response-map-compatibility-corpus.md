# APIShield response map compatibility corpus v1

The four synthetic OpenAPI pairs in
`fixtures/evaluation/response-map-compatibility-corpus-v1/corpus.json` exercise
[the response map comparator](../architecture/openapi-response-map-values.md)
on `GET /metrics`. Each pair has hand-written labels. Before replay, the test
checks them against a table of types that existing consumers can accept.

| Old map value type | Compatible new types |
| ------------------ | -------------------- |
| integer            | integer              |
| number             | integer, number      |
| string             | string               |
| boolean            | boolean              |

The first seed widens `200` JSON from integer to number, changes `200` detail
from string to boolean and changes `206` JSON from boolean to string. The
`206` detail map narrows to integer and the `200` summary map stays unchanged.
The second seed widens only the `206` detail map while `200` JSON narrows.
The two clean pairs cover narrowing alone and media key reordering with a
change of case.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-map-compatibility-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All four comparisons must return `complete`. Within each case the scorer
matches each observation to one unused label by code, path, method, status,
lowercase media type, `additionalProperties` location, before and after types,
and `static_tool` evidence level. Duplicate observations count as extras.
Unmatched labels count as misses.

The replay measured 4 matches, 0 extras and 0 misses. Precision (matches
divided by observations) and recall (matches divided by labels) were both
1.00. In the first seed, swapping the two JSON statuses or swapping the two
`200` media types preserved the finding count. Each swap left 1 match, 2
extras and 2 misses, reducing both scores to 1/3 for that case.

These results cover only retained inline JSON maps with primitive values in
`compareOpenApiResponseMapValues`. They say nothing about references, composed
schemas, live API behavior or overall APIShield quality. External corpus
evaluation, the owner-set quality target and the manifest or prompt regression
gate remain outside this local replay.
