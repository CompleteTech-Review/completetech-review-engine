# APIShield response header decoder changes corpus v1

The seven fictional OpenAPI comparisons in
`fixtures/evaluation/response-header-decoder-changes-corpus-v1/corpus.json` replay
`openapi-response-header-media` without changing the comparator. The seeded case
exchanges the `X-Result` decoders on `GET /reports` statuses `200` and `206`; the
overall media set stays the same, while the expected findings are labeled
independently by method, path, status, header and old media type. Clean cases cover
a case-only header rename, a removed header, an ignored `Content-Type` change and
the same header name changing on a different operation. Mixed content and schema,
and a malformed schema declaration, are labeled inconclusive.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-header-decoder-changes-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches full diagnostics one to one within each case. Five complete
comparisons form the precision and recall denominator: the status exchange has
two expected findings, the separate operation has one, and the three clean
comparisons have none. The measured counts are 3 true positives, 0 extras and 0
misses, for precision 1 and recall 1. The two inconclusive inputs are checked
separately and excluded from both denominators. Perturbing one expected status
produces one extra and one miss in the seeded case, demonstrating that the scorer
detects a label mismatch.

These results describe a small synthetic corpus for this comparator's bounded
header media subset. They do not set an APIShield quality floor or a CI gate.
External datasets and live API behavior remain unmeasured.
