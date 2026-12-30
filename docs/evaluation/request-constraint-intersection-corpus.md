# APIShield request constraint intersection corpus v1

`packages/evidence/test/fixtures/evaluation/request-constraint-intersection-corpus-v1/corpus.json`
contains five synthetic checkout API revisions. The available cases combine
`compareOpenApiRequestNumberLimits` and `compareOpenApiRequestStringLimits` on
the same OpenAPI request operations. They cover simultaneous numeric and string
minimum and maximum narrowing, an inclusive minimum becoming exclusive at the
same value, and absent bounds becoming explicit. A separate `GET /checkout`
control widens both kinds of bounds while `POST /checkout` remains a distinct
operation. The unresolved `$ref` case is labeled unavailable and scored apart
from complete evidence.

The test projects the fixture's JSON schemas by property type before calling
each helper. This keeps the operation, path, method, and revision paired while
presenting each narrow helper only the schema properties it supports. No
production comparator is changed.

Expected diagnostics are literal fixture labels authored from the before and
after documents and comparator contracts, independently of detector output.
The replay matches each actual observation to at most one expected label using
the full diagnostic, separately for each detector and each case. It also
reverses object declaration order and requires identical results. Changing one
expected path label in the perturbation check yields 1 true positive, 1 extra,
and 1 miss in that case's numeric detector results.

Across available cases, the current replay measures 9 true positives, 0 extras,
and 0 misses. Precision is 9/(9+0) = 1.00 and recall is 9/(9+0) = 1.00. These
denominators include the numeric and string detector observations from the
available cases, including the clean widening control's zero observations.
There are 4 available cases and 1 unavailable case. The unresolved case gives
one inconclusive result per detector and is excluded from both metric
denominators; it is not treated as a clean result.

Run locally from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/request-constraint-intersection-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This is a small offline evaluation of two narrow static helpers over synthetic
inline OpenAPI schemas. Its static-tool evidence does not establish model or
specialist quality, a production evaluation floor, broad OpenAPI compatibility,
live GitHub execution, or coverage of unresolved references. No production
code, companion evaluation repository, model floor, or CI quality gate is
changed by these results. Any owner-set floor or gate remains open for the
relevant owners to decide and implement.
