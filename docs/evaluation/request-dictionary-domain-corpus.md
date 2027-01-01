# APIShield request dictionary domain corpus v1

The [nine hand-labeled OpenAPI pairs](../../fixtures/evaluation/request-dictionary-domain-corpus-v1/corpus.json)
exercise [request map value narrowing](../architecture/openapi-request-map-values.md)
with `compareOpenApiRequestMapValues`. Each operation has one eligible dictionary
at `requestBody.content["application/json"].schema.additionalProperties`.
Response dictionaries are outside this measurement.

The example request `{"priority":"low"}` fits three operations before the edit.
Only `POST /tasks` replaces `low` with `top` in its three-member JSON enum.
`POST /drafts` and `PUT /tasks` still accept the example as JSON, even though a
separate vendor media type on `PUT /tasks` loses `low`. The example uses a shared
dictionary key because the comparator supports root maps and treats declared
properties as unsupported.

Other seeds narrow numbers to integers, add both string length bounds and
introduce a boolean enum. The new enum reports an empty `removedValues` list
because there was no previous enum. On `/limits`, POST raises the minimum and
PUT lowers the maximum. Each loosens the opposite bound. Widening and enum
reordering are clean controls.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/request-dictionary-domain-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay checks the exact case inventory and matches diagnostics one to one
within each case. Each affected operation counts once, including its path,
method, ordered constraints, values and `static_tool` evidence. Seven complete
comparisons yielded **6 true positives, 0 extras and 0 misses**. Precision and
recall were both **1.00**. Changing only the path, method or removed enum value
in the substitution label produced one extra and one miss in each trial.

Two comparisons were inconclusive and excluded from both rates. An array value
in the old document and an object value in the new document each produced a
single `inconclusive` diagnostic. The latter also suppressed an otherwise visible
number-to-integer change on `PATCH /weights`.

These local results cover only the synthetic inputs above. External replay,
an APIShield quality floor and regression policy remain with the evaluation owners.
