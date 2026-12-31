# APIShield response header loss corpus v1

The six fictional OpenAPI comparisons in
`fixtures/evaluation/response-header-loss-corpus-v1/corpus.json` evaluate only
response header presence. The seeded case removes `X-Request-Id` from
`POST /orders` status `201` while that header remains on a different method, a
different path and another status. Controls cover a corrected revision, a
case-only rename and an added header. Ambiguous case variants and an unresolved
header reference are labeled inconclusive.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-header-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Expected labels are authored directly in the fixture, independently from the
comparator. The test requires the stable case ID set and matches full
diagnostics one to one. On complete comparisons, the current labels yield 1
true positive, 0 extras and 0 misses: precision 1 and recall 1. Both
inconclusive cases are checked separately. Changing a seeded label's method
produces one extra and one miss. Reversing path order leaves the diagnostic
attribution unchanged.

These measurements describe six synthetic inputs to this comparator's narrow
header-presence subset. They are not a model or specialist quality estimate, a
production evaluation floor, a release threshold or a broad API compatibility
claim. External datasets, release thresholds, provenance and live tool
execution are outside this local evaluation.
