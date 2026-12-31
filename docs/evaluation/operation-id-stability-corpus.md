# OpenAPI operation ID stability corpus v1

The four fictional, fixed revision comparisons in
`fixtures/evaluation/operation-id-stability-corpus-v1/corpus.json` replay the
decoded documents through `compareOpenApiOperationIds`. The seeded revision swaps
two explicit IDs on retained method and path coordinates, removes a third ID, and
introduces a duplicate ID on both `GET` and `POST` at `/collision`. Its controls
retain a preexisting duplicate, add a newly named operation, and remove the complete
`GET /retired` route. The corrected revision restores the swapped IDs and the
removed ID while removing the new collision. The independent clean revision adds
new routes and an operation without changing an existing explicit ID. A final case
uses an unsupported path reference and must remain inconclusive.

The expected diagnostic labels are listed separately in the corpus and matched to
actual diagnostics one to one using the complete diagnostic object, including kind,
method, path and operation ID values. The test also perturbs a method label and
requires the match to produce one extra and one miss. From the repository root,
with Node 24 and dependencies installed, replay the corpus with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/operation-id-stability-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The current local score across complete comparisons is 7 true positives, 0 extras
and 0 misses: precision 1 and recall 1. One unsupported comparison is unscored and
reported as inconclusive, not clean. These figures describe only this small set of
synthetic decoded documents and the comparator's supported subset. They are not a
specialist quality estimate, floor or CI policy. Production code, companion data,
quality floors and CI policy are unchanged.
