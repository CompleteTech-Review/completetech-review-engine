# OpenAPI parameter nullability paired corpus v1

`fixtures/evaluation/parameter-nullability-corpus-v1/corpus.json` contains seven
synthetic before/after OpenAPI 3.0 pairs for replay through
`compareOpenApiParameterNullability`. The determinate cases cover two affected
operations, path-level parameter inheritance with an operation override that
preserves nullability, a query parameter and header with the same name, omitted
`nullable` versus explicit `false`, optionality changes, and a clean comparison.
Unsupported schema references and ambiguous duplicate parameters are separate
unavailable controls.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/parameter-nullability-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Expected diagnostics are stored in the fixture independently from replay output.
The test matches the complete diagnostic objects one to one, including method,
path, parameter location and name, and `static_tool` attribution. On the five
determinate pairs it measures 8 true positives, 0 extras and 0 misses: precision
1.00 and recall 1.00. The two unsupported or ambiguous pairs are reported
separately as unavailable and excluded from those metrics. A deliberately wrong
method label produces an extra and a miss. Swapping the two affected operation
attributions preserves the count of two observations but yields 0 matches, 2
extras and 2 misses, so aggregate counts alone cannot pass the comparison.

These are local synthetic measurements of the comparator's supported subset.
They do not establish production prevalence, model or specialist quality, or a
quality floor; none is set by this replay.
