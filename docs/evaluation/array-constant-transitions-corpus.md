# ModelGuard nested array item constant transitions corpus v1

The versioned synthetic corpus at `packages/evidence/test/fixtures/evaluation/array-constant-transitions-corpus-v1/corpus.json` hand-labels seeded changes and a clean unchanged schema. Its seeded cases cover two constants swapped across retained nested array paths with the same restriction count, additions and removals of `false`, zero and explicit `null`, and a nested property name containing both slash and tilde. A retained array item type change is labeled inconclusive and reported separately. The replay uses `model-array-item-constant` unchanged; diagnostic matching requires the exact escaped item pointer and kind, and serialized diagnostics must not contain the synthetic canary constant.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/array-constant-transitions-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The three seeded cases produce 9 hand-labeled changes; the one clean case produces none. Matching is one to one within each case by exact pointer and kind, then aggregated: 9 true positives, 0 false positives and 0 misses. Precision is 9 / (9 + 0) = 1; recall is 9 / (9 + 0) = 1. The separate inconclusive denominator is 1 case (one retained type change), excluded from supported precision and recall. A perturbed expected pointer yields 0 true positives, 1 false positive and 1 miss, showing that label drift fails.

This is a local synthetic comparator replay. It does not measure external datasets, schema extraction, model quality, live review outcomes or full ModelGuard behavior. It sets no quality floor or CI gate; external dataset coverage, quality floors and gate decisions remain open for their owners.
