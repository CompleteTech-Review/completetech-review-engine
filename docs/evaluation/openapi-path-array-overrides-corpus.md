# OpenAPI inherited path array overrides corpus v1

The six fictional revision pairs in
`fixtures/evaluation/openapi-path-array-overrides-v1/corpus.json` are replayed
through the production `compareOpenApiPathArraySerialization` implementation.
They cover a changed inherited path parameter with a retained operation override,
removal of an override so only that operation changes, matrix explode changes
(comma-separated values to repeated keys), label explode changes (commas to dots),
and controls for implicit defaults and the wire-equivalent simple explode toggle.
The matrix and label cases also repeat the parameter name at another path to check
that findings do not cross-match by name alone.

Each independently authored expected diagnostic labels the method, path, path
parameter, and before and after effective style/explode representation. The Vitest
replay matches complete diagnostic objects one to one, so duplicate labels cannot
reuse a single result. It measures precision, recall, and false positives on the
clean case. Unsupported parameter references and ambiguous duplicate declarations
are each required to return inconclusive and are excluded from the score; they
are not counted as clean comparisons.

The local score is 4 true positives, 0 extras, and 0 misses: precision 1, recall
1, and 0 clean-case false positives. Two cases are inconclusive. These results cover
only the small synthetic decoded-document set and the comparator's supported
subset. The comparator handles retained inline primitive path arrays; it does not
resolve references, and an ambiguous parameter declaration makes the document
inconclusive. This corpus is an evaluation artifact, not a specialist floor or CI
policy. Production code, companion repositories, and owner-approved floors are
unchanged.

Run the focused replay from the repository root with Node 24 and installed
dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/openapi-path-array-overrides-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
