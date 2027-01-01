# APIShield request and response media corpus v1

`fixtures/evaluation/media-contract-corpus-v1/corpus.json` contains six fictional decoded OpenAPI before/after pairs with hand-authored labels. Each pair is passed unchanged to both `compareOpenApiRequestMediaLoss` and `compareOpenApiResponseMedia`. The cases cover request and response format losses on different operations sharing `/shared`, a response format removed from both 200 and 201, reordered maps, a restored request format, a removed operation, and an unresolved request reference.

The focused suite is:

```sh
pnpm --filter @ctr/evidence exec vitest run test/media-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Complete comparisons produce 3 labeled diagnostics: 3 true positives, 0 extras and 0 misses. Request media measures 1/1 precision and 1/1 recall; response media measures 2/2 precision and 2/2 recall. The suite separately records one inconclusive request comparison and three inconclusive response comparisons. It matches full diagnostic objects one to one and deliberately substitutes a request label for the response-side inconclusive label to verify direction drift is caught at the same label count.

The comparators currently accept different decoded operation shapes. A request body on a POST makes the response comparator classify that whole pair as inconclusive, so response media in both the shared-path and restored-request cases are hand-labeled unsupported and is not included in response precision or recall. Similarly, the unresolved request reference is inconclusive. These cases remain distinct from clean comparisons. The corpus therefore measures the existing helpers without changing production behavior; it does not establish performance on combined request/response changes, broader OpenAPI documents, external datasets, a quality floor or a CI gate. Companion data and quality decisions remain open for their owners.
