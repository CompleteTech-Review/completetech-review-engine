# APIShield parameter media replacement corpus v1

The [v1 corpus](../../fixtures/evaluation/parameter-media-replacement-corpus-v1/corpus.json)
contains 11 synthetic before/after pairs covering OpenAPI 3.0 and 3.1. Each
pair has independently written status and diagnostic labels. To replay them
through `compareOpenApiParameterContentLoss`, run this command from the
repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/parameter-media-replacement-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What changes

- On `POST /reports`, the inherited `view` query parameter changes from
  `application/json` to `application/xml`. The sibling `GET` keeps its
  `text/plain` override. The same-named header stays unchanged on both methods.
- On `PATCH /reports/{id}`, the local `id` override switches from JSON content
  to a schema. The parameter remains present. The sibling `GET` still inherits
  `text/plain`.
- On `GET /search`, the query and header named `mode` have separate findings.
  The cookie named `mode` stays unchanged. On `POST /exports`, a local
  `x-FORMAT` overrides the inherited `X-Format` while `GET` keeps the original.
- Changes to `Accept`, `Content-Type` and `Authorization` headers are ignored.
  Removing content from the `Accept` query parameter still counts. Other clean
  controls cover case-only header and media edits, a case-sensitive query
  rename, a deleted parameter and newly added content.

## Local results

The replay matches full diagnostics one to one within each pair, in any order.
Each label pins the code, path, method, effective parameter name and location,
lowercase old and new media types (`null` for removal), and `static_tool` evidence.

Eight comparisons completed, including three clean pairs. Three replacements
and three removals yielded **6 true positives, 0 extras and 0 misses**.
Precision was **1.00** and recall was **1.00**. Three inconclusive comparisons
each returned only the `inconclusive` diagnostic and were excluded from both
rates. These cover multiple media entries before or after the change and
duplicate header spellings. Adding a second media type on `POST /formats`
suppresses an otherwise visible removal on `GET /formats`.

Deliberately assigning the `POST /reports` label to `GET` yields zero matches,
one extra and one miss. Precision and recall both drop to zero for that pair.
Duplicating an observation lowers only precision. Duplicating a label lowers
only recall.

These measurements apply only to the [comparator's supported subset](../architecture/openapi-parameter-content-loss.md)
on these synthetic pairs. External evaluations, specialist quality floors and
regression policy remain unchanged.
