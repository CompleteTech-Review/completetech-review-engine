# APIShield success response comparator replay v1

The versioned fixture at
`packages/evidence/test/fixtures/evaluation/success-response-corpus-v1/corpus.json`
contains five fictional pairs of decoded OpenAPI documents. Every pair is passed
unchanged to `compareOpenApiSuccessResponses`, `compareOpenApiResponseMedia`
and `compareOpenApiResponseHeaders`. The expected findings are separately
authored labels, matched one to one using the complete diagnostic identity.

The seeded pairs cover a lost 2xx response and nested omissions inside retained
responses. The nested case removes `text/csv` from `GET /reports` while retaining
status 200, and removes `x-request-id` from `POST /reports`; the same header on
`PUT /reports` remains. Case-only header spelling changes on the GET operation
are treated as unchanged. The restored and clean cases expect no findings. An
unresolved response reference is classified unknown and must yield an
inconclusive result from all three helpers; unknowns are kept out of the
complete-case precision and recall denominators.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/success-response-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay scores each comparator separately over four complete cases. Each
currently has 1 true positive, 0 extras and 0 misses, for precision 1/1 and
recall 1/1. The fifth case is unknown and excluded from those denominators. A
perturbed media label changes the method identity and is scored as one extra
and one miss. These results measure only these local helpers on these synthetic
pairs: they do not estimate agent quality, establish broad OpenAPI
compatibility, validate source documents or prove live execution. Agent floors
and CI gates are unchanged.
