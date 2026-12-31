# APIShield response header requiredness corpus v1

The five fictional comparisons in
`fixtures/evaluation/response-header-requiredness-corpus-v1/corpus.json` exercise
`compareOpenApiResponseRequiredHeaders` independently from response header removal.
The seeded `/orders` `POST` case keeps `X-Request-Id` present and weakens its
required guarantee on successful statuses `201` and `202`. It covers a case-only
spelling change and both `required: false` and an omitted flag. The same header
on the unrelated `400` response is also weakened and correctly produces no
finding. Controls cover a corrected head, a strengthened guarantee, unchanged
requiredness under a case-only rename, and an unsupported header reference.
Specifications are inline synthetic JSON values; no reference resolution or
external evaluation repository is used.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-header-requiredness-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The fixture carries the expected labels independently of the comparator. The
replay requires the stable case ID set and matches complete diagnostics one to
one, including exact path, lowercase method, response status and normalized
header name. A deliberately misattributed status counts as one extra and one
miss. On complete comparisons the corpus yields 2 true positives, 0 extras and
0 misses: local precision 1 and recall 1. The unresolved reference is counted
separately as one inconclusive case.

This is a five-case synthetic measurement of the comparator's supported subset.
It is not an external evaluation, a broad API compatibility claim or a release
threshold. External corpus results and any release target remain unresolved and
require the evaluation owners' decisions and data.
