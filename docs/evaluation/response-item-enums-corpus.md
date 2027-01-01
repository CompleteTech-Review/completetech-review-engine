# APIShield response item enums corpus v1

The [seven synthetic OpenAPI 3.1 pairs](../../fixtures/evaluation/response-item-enums-corpus-v1/corpus.json)
measure which scalar values a retained JSON response array newly permits in
`items.enum`. The [comparator](../architecture/openapi-response-array-enums.md)
reports contract changes at the `static_tool` evidence level. The results say
nothing about which values a server actually returns.

For `GET /job-codes`, status `200` replaces `"1"` with `1` while `202` makes
the reverse change. Both enum lengths and the combined set stay the same.
Another pair adds `null` and `false` only to `202`, alongside their string
lookalikes. The POST cases exchange `"held"` and `"new"` across statuses and
add both `1` and `"1"` on `/job-codes/preview`. The neighboring GET stays
unchanged. Narrowing and declaration reordering each produce no findings.

## Focused replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-item-enums-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay calls `compareOpenApiResponseArrayEnums` and matches observations
one to one against independent literal labels within each case. It checks the
full diagnostic, including code, path, method, exact status, canonical media
type, `items` location, evidence level, ordered `addedValues` and `addedCount`.
It also scores each added scalar at those same response coordinates, preserving
its JSON type. A duplicate observation counts as an extra and an unmatched
label counts as a miss.

Five comparisons completed, including three with additions and two clean
controls.

| Unit                 | True positives | Extras | Misses | Precision | Recall |
| -------------------- | -------------: | -----: | -----: | --------: | -----: |
| Response diagnostics |              6 |      0 |      0 |      1.00 |   1.00 |
| Added scalar values  |              8 |      0 |      0 |      1.00 |   1.00 |

Two comparisons were inconclusive and excluded from both scores. A `oneOf`
in the updated items and a `$ref` in the original items each suppressed an
otherwise visible addition on the other status. Each returned only the
`inconclusive` diagnostic.

In separate checks on the two-label GET pair, changing the `200` label to
expect `"1"` or moving it to `202` produced one match, one extra and one miss.
Precision and recall both fell to 0.50 for each unit.

These measurements cover only the local synthetic cases. External evaluation,
the per-agent quality floor and any regression gate remain with their owners.
