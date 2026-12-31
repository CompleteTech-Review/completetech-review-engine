# APIShield deepObject member contract corpus v1

Run the offline replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/deep-object-member-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

[Seven synthetic OpenAPI request pairs](../../fixtures/evaluation/deep-object-member-contract-corpus-v1/corpus.json)
carry independent status and diagnostic labels. Each query object stays optional.
For example, a caller can omit `filter` on `GET /orders`. If supplied, the object
used to require `region` and `priority`. It now requires `region` and `status`.
Counting required members would miss that change.

| Pair                           | Expected result                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| `inherited-swap-with-override` | GET and HEAD inherit the new `filter.status` requirement. POST keeps its own declaration. |
| `opposite-method-swaps`        | GET now requires `filter.status` and the POST override now requires `filter.region`.      |
| `opposite-parameter-swaps`     | On `GET /routes`, `from.zone` and `to.city` become required.                              |
| `clean-masked-change`          | An unchanged GET override hides the path-level change.                                    |
| `clean-optional-addition`      | Adding optional `status` and reordering required members leaves both methods clean.       |
| `ambiguous-before`             | Duplicate parameter declarations make the comparison inconclusive.                        |
| `referenced-after`             | An unresolved POST reference suppresses even the apparent GET change.                     |

## Local results

Vitest runs [compareOpenApiParameterDeepObjectFields](../architecture/openapi-parameter-deep-object-fields.md)
and checks the version, status and exact diagnostics. Each observation can match
one label in its own pair by code, path, method, parameter name and location,
field and `static_tool` evidence. The five complete pairs yielded **6 true
positives, 0 extras and 0 misses**. Precision (matches divided by observations)
and recall (matches divided by labels) were both **6/6 = 1.00**. The two
inconclusive pairs were checked separately and excluded from both denominators.

Changing the expected GET field from `status` to `priority` in the first pair
produces one miss and one extra. Exchanging the two fields across methods or
parameters preserves the totals but produces two misses and two extras per pair.

These measurements cover only direct members in the helper's supported subset.
They establish no live compatibility guarantee, specialist quality floor or release gate.
