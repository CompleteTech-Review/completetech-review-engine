# APIShield response nullability corpus v1

This synthetic, versioned corpus replays decoded OpenAPI documents through
`compareOpenApiResponseNullability`. Its labels match the full observation tuple:
diagnostic code, path, method, exact response status, canonical media type,
property and evidence level. The fixtures cover omitted `nullable` widening,
explicit false to true, narrowing, unchanged values, type substitution, and the
same property under different methods and statuses. A separate case verifies
that a change on status `202` cannot satisfy a label for `200`.

Run it with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/response-nullability-corpus.test.ts --maxWorkers=1
```

The corpus has five supported cases and five labeled observations. The replay
measured 5 true positives, 0 extras and 0 misses: precision is 1.00 and recall
is 1.00. The scorer uses one-to-one exact diagnostic matching, so duplicate
observations count as extras and unmatched labels count as misses. The test also
changes an expected status deliberately; that wrong label scores 0 true
positives, 1 extra and 1 miss.

One OpenAPI 3.1 union case is marked inconclusive and excluded from precision
and recall. This floor covers only the synthetic supported subset represented
here. It excludes unresolved references, nested or composed schemas, non-JSON
responses, runtime behavior, live tools, production behavior, the official
evaluation gate and companion repositories. No owner-set per-agent floor or
official gate is claimed by this local replay.
