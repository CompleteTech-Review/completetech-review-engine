# APIShield offline baseline corpus v1

The six fictional API contract comparisons in
`fixtures/evaluation/api-shield-baseline-v1/corpus.json` carry literal labels
authored independently of `compareOpenApiOperations`. Seeded heads include a
removed `POST /orders` while `GET /orders` remains, a newly required
`includeHistory` query parameter, and an optional addition. The corpus also
includes a corrected revision, a clean head with additive operations and an
optional parameter, and an unsupported document whose otherwise visible
operation removal must be suppressed by an explicit inconclusive result.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/api-shield-baseline-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs the real comparator, requires the exact case ID set, checks status
separately, and matches full diagnostics one to one within each case. For
complete comparisons the current labels yield 2 true positives, 0 extras and 0
misses: precision 1 and recall 1. The unsupported case yields one inconclusive
result; it receives no complete-comparison diagnostic score. A changed method in
a label produces one extra and one miss. Missing cases and any diagnostic that
differs in code, path, method, parameter identity or evidence level fail.

These measurements describe only six synthetic inputs to the comparator's
documented subset. They are not model or specialist quality estimates, a broad
API compatibility claim, schema validation, a production evaluation floor, or a
CI regression gate. They do not establish provenance, document completeness,
live tool execution or behavior beyond this helper. Companion evaluation data,
quality floors and CI policy remain with their respective owners.
