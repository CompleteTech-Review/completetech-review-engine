# View origin exchanges corpus v1

`fixtures/evaluation/view-origin-exchanges-corpus-v1/corpus.json` contains synthetic before and after view origin inventories with hand-authored exact finding labels. The replay calls `compareMigrationViewColumnOriginDrift` from `packages/evidence/src/migration-view-column-origin-drift.ts` unchanged. It covers two same-typed outputs exchanging direct sources while retaining names and ordinals, identically named relations in separate schemas, stable identities across display renames, a computed output, an unrelated view with the same output name, and incomplete evidence.

The five complete cases produce four expected and four observed findings. One-to-one exact matching gives 4 true positives, 0 false positives and 0 false negatives. Precision is 4/(4+0) = 1.00; recall is 4/(4+0) = 1.00. Clean cases contribute no positive labels; the incomplete case is rejected and excluded from both denominators. Changing one expected source column identity in the seeded exchange case yields 1 true positive, 1 false positive and 1 false negative, for precision 1/2 and recall 1/2.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/view-origin-exchanges-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These are local synthetic results for the existing comparison helper. They do not measure external datasets, an agent, production data or a quality floor. No external evaluation dataset, floor or CI gate is changed.
