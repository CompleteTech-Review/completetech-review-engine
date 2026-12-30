# APIShield offline body contract corpus v1

The six fictional comparisons in
`fixtures/evaluation/api-body-contract-corpus-v1/corpus.json` evaluate the actual
request media, required request property and response media comparators. The seeded
cases retain `POST /orders` while removing its JSON request media type, add one newly
required request property alongside an optional property addition, and remove JSON
response media from status `200` while retaining it on `201`. A corrected revision
restores the lost request media and response media and makes the added property
optional. A clean head and a request body reference that the comparators cannot
resolve complete the exact case set.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/api-body-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite requires the exact six case IDs and an independently authored label list
for each comparator in every case. It runs each real comparator and matches the full
diagnostics one to one, including comparator, method, path and changed media type or
property (and response status where applicable). A changed method label is asserted
to produce an extra and a miss. Complete comparisons are scored separately for each
comparator; the corpus currently yields one true positive, zero extras and zero
misses per comparator, for precision 1 and recall 1 on each. Each comparator has one
unsupported-reference case, recorded as unavailable and excluded from those rates;
it is explicitly inconclusive rather than clean.

These results describe only six synthetic inputs to the comparators' documented
subsets. They are not model or specialist quality estimates, production evaluation
floors or CI regression policy. They do not establish behavior beyond these inputs
or support unresolved OpenAPI references. Companion evaluation data, quality floors
and CI policy remain untouched.
