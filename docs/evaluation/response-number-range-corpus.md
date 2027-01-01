# OpenAPI response number range corpus v1

The five fictional comparisons in
`fixtures/evaluation/response-number-range-corpus-v1/corpus.json` replay the actual
`compareOpenApiResponseNumberBounds` comparator. They cover a widened lower bound,
removed upper bound, an exclusive endpoint made inclusive, tightened controls, a
corrected revision and a retained property whose schema cannot be resolved. The
seeded cases repeat `amount` across operations and 2xx statuses so labels verify
method, path, status, bound side and endpoint instead of property name alone. Inputs
contain response schemas only; request constraints are outside this evaluation.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-number-range-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact five unique case IDs and compares complete diagnostics
one to one. Changing an expected status produces one extra and one miss. On the
current comparator, the three complete comparison cases with findings yield five
true positives, zero extras and zero misses (precision 1, recall 1); the two
complete controls have no diagnostics. One unresolved schema case is inconclusive
and excluded from those counts.

These local counts describe only these synthetic inputs and the comparator's
documented subset. They are not model or specialist quality estimates, production
quality thresholds or release gates. They do not establish behavior beyond these
inputs or resolve external schemas. External evaluations, quality thresholds and
release policy remain unchanged.
