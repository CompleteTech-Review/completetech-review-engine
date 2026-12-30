# APIShield success response loss corpus v1

The versioned fictional inputs in
`fixtures/evaluation/success-response-loss-corpus-v1/corpus.json` evaluate
`compareOpenApiSuccessResponses` against independently authored expected labels.
The cases cover OpenAPI 3.0 and 3.1, removal of `202` from `POST` while `GET`
retains it, a corrected revision that restores `202`, an additive clean revision,
and a removed operation whose response loss must not be counted twice. Every
finding is labeled by exact path, lowercase method and three-digit status.

Three separate cases put a `default` response, a `2XX` range and an unresolved
response reference in the inconclusive group. Each must return the generic
inconclusive result, and that result scores as an extra if treated as a clean
comparison. Inconclusive cases are excluded from complete-comparison precision
and recall.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/success-response-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches diagnostics one to one. It also demonstrates that changing the
method in a label produces one extra and one miss, while duplicating a correct
observation produces an extra. The complete cases currently yield 2 true
positives, 0 extras and 0 misses: precision 1 and recall 1. Three cases are
inconclusive and receive no clean-comparison credit.

These results cover only the fictional inputs and the documented subset of this
comparator. They do not establish broad APIShield or model quality, production
quality floors, complete OpenAPI validation, reference resolution, provenance or
live tool execution. Quality floors and CI policy remain unchanged.
