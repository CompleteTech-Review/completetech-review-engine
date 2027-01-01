# OpenAPI request array example fit corpus v1

`fixtures/evaluation/openapi-request-array-example-fit-v1/corpus.json` holds
the locally authored clean, defect and unknown cases. The Vitest replay invokes
`compareOpenApiRequestArrayExampleFit` directly and matches findings to labels
by the exact operation, media type, example key and duplicate index pair.
Cases with unsupported composition are counted as unknown and excluded from
precision and recall.

The local replay has 2 true positives, 0 false positives and 0 false negatives:
precision is `2/2 = 1.00`, and recall is `2/2 = 1.00`. One complete case is
clean and one unsupported case is unknown. These small offline results are not
external evaluation results and do not set a release floor.

Run the replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/openapi-request-array-example-fit.test.ts --maxWorkers=1
```

External evaluations, release floors and runtime exports remain outside this
change. The corpus does not establish broad OpenAPI compatibility or runtime
behavior.
