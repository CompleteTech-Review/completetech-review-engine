# APIShield pattern direction corpus v1

[The fixture](../../fixtures/evaluation/api-pattern-direction-corpus-v1/corpus.json)
pairs requests and responses in four revisions of one synthetic OpenAPI 3.0.3
contract. Each case names two decoded revisions. The replay passes both directly
to [the request comparator](../architecture/openapi-request-patterns.md).
[The response comparator](../architecture/openapi-response-pattern-loss.md)
rejects operations containing `requestBody`, so it receives copies of those same
revisions with only that field removed from each operation.

## What the six cases measure

- On `POST /parcels`, adding a pattern to the request property `code` restricts
  input. Removing that pattern from the `201` response property `code` loses a
  declared guarantee. Reversing the same pair relaxes the request and restores
  the response guarantee. Both comparators return zero findings on the reverse
  and on the unchanged control.
- Replacing nonempty text on both sides of POST `zone` and PUT `code` produces
  change diagnostics. The replay treats even `[unclosed` as opaque text. It
  never compiles or executes patterns or infers which expression is stricter.
- An omitted request pattern becoming `""` leaves `code` unrestricted. Going
  from `""` to nonempty text adds a restriction. An empty response pattern in
  either revision makes the response comparison inconclusive, suppressing even
  the loss of the neighboring `zone` pattern. Both request comparisons still count.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/api-pattern-direction-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches independently written labels one to one within each case and
side. It compares the full diagnostic, including path, method, media type,
property, change code and evidence level, plus response status and reported
pattern text. Substituting `put` for `post` on the response loss label gives
zero matches, one extra and one miss. A duplicate can consume only one label.

| Side     | Complete | Inconclusive | True positives | Extras | Misses | Precision | Recall |
| -------- | -------: | -----------: | -------------: | -----: | -----: | --------: | -----: |
| Request  |        6 |            0 |              4 |      0 |      0 |      1.00 |   1.00 |
| Response |        4 |            2 |              3 |      0 |      0 |      1.00 |   1.00 |

Only complete comparisons contribute to precision (matches divided by findings)
and recall (matches divided by labels). Together they yielded seven matches,
zero extras and zero misses. These local scores cover only this synthetic
`static_tool` replay. External evaluation, an owner-set APIShield quality floor
and regression policy remain outside its scope.
