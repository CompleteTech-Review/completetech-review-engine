# ModelGuard output schema baseline corpus v1

The versioned synthetic cases in `packages/evidence/test/fixtures/evaluation/model-guard-baseline-v1/corpus.json` have literal expected field paths and change kinds authored independently from comparator output. Cases cover a required field becoming optional, a corrected schema revision, several simultaneous changes, an unchanged pair and an unsupported nested schema. The corrected revision reports the schema changes made while restoring its intended contract; the comparator describes deltas and does not decide whether a revision is good. No inference or provider request is made.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/model-guard-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay matches observations one to one by case, exact field path and change kind. The supported cases measured 7 true positives, 0 false positives and 0 misses: precision is 7 / (7 + 0) = 1, and recall is 7 / (7 + 0) = 1. A changed field label produces 0 true positives, 1 false positive and 1 miss, so the test proves that label drift fails. The unsupported nested schema is checked separately for `inconclusive` status and its single inconclusive diagnostic; it is excluded from the clean and supported score because uncertainty cannot establish no change.

This small corpus measures only the bounded offline comparator on synthetic decoded schema pairs. It does not evaluate schema extraction, model quality, runtime output validation, full ModelGuard behavior or real review outcomes. It sets no quality floor or CI policy; those remain open for their owners.
