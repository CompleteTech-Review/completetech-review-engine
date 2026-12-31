# ModelGuard nested numeric endpoints corpus v1

The versioned synthetic cases in `packages/evidence/test/fixtures/evaluation/numeric-endpoints-corpus-v1/corpus.json` label the full nested property path, bound direction, endpoint values and inclusive or exclusive state independently from comparator output. They cover equal endpoints becoming exclusive, tightening both sides of a negative interval, a new zero limit, widening, sibling properties sharing a leaf name and an unsupported schema. The replay calls `compareModelNumericOutputBounds` directly and requires `model_inferred` attribution; it does not run a model or contact a provider.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/numeric-endpoints-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact six case IDs and matches complete observations to labels one to one across path, direction, values and exclusivity. The supported cases have 7 true positives, 0 false positives and 0 misses: precision is 7 / (7 + 0) = 1 and recall is 7 / (7 + 0) = 1. A duplicate observation can match only one of two identical labels, leaving one miss. Widening is a supported clean case and is kept distinct from the unsupported schema, which is reported as unavailable evidence (`inconclusive`) and excluded from scoring.

These local scores measure only this small synthetic replay of the bounded offline comparator. They do not measure model quality, schema extraction, runtime validation or real review outcomes, and set no quality target or CI gate. External replay and any quality target remain open for their respective owners.
