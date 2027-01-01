# ModelGuard string output restriction corpus v1

The versioned synthetic pairs in `fixtures/evaluation/string-output-restriction-corpus-v1/corpus.json` independently label each newly restrictive string bound by property, direction and exact prior and current limits. Cases cover a previously unbounded maximum, an omitted minimum becoming positive, simultaneous tightening at both ends, a tightening with relaxation on another property, and a removed property with clean declaration reordering. The replay calls `compareModelStringOutputBounds` from `@ctr/evidence` directly and checks the exact seven case IDs.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/string-output-restriction-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The five supported observations produce 5 true positives, 0 false positives and 0 misses: precision is 5 / (5 + 0) = 1 and recall is 5 / (5 + 0) = 1. A supported clean case is reported separately. The unsupported composed schema and invalid-limit comparison are inconclusive and excluded from the measured population; the invalid case also contains a separate otherwise measurable edit, verifying that the comparator returns no partial observations. The test deliberately changes exact labeled limits and confirms that the wrong labels fail one-to-one matching.

These scores measure only this small synthetic replay of the bounded offline comparator. They do not measure schema extraction, model quality, live output validation or real review outcomes, and set no quality floor or CI gate. External evaluation and any quality target remain open for their respective owners.
