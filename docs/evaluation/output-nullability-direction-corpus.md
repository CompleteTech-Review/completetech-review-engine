# ModelGuard output nullability direction corpus v1

The versioned synthetic pairs in `fixtures/evaluation/output-nullability-direction-corpus-v1/corpus.json` exercise widening and narrowing on separate retained properties in one schema, reordered type arrays, optional versus nullable fields, added and removed keys, corrected revisions, and unsupported schema composition. Every supported pair has a reverse case. Expected labels name the exact property and direction; the replay independently derives direction from whether the old and new supported types admit `null`. Required-list changes do not count as nullability changes, and added or removed properties do not receive labels.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/output-nullability-direction-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay matched all 8 expected labels one to one: 8 true positives, 0 false positives and 0 misses, for local precision 8 / (8 + 0) = 1 and recall 8 / (8 + 0) = 1. Reversed pairs assert opposite directions for changed properties and no diagnostics for stable properties. The unsupported composition is reported as inconclusive and kept outside the score.

This is an offline evaluation of the bounded comparator on synthetic decoded schemas. It does not call a provider or prove runtime output validation, schema extraction quality, full ModelGuard behavior or real review outcomes. It sets no release threshold; external evaluation integration and release-floor decisions remain open for their owners.
