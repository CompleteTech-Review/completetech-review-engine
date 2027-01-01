# Clone pair churn corpus v1

`fixtures/evaluation/clone-pair-churn-corpus-v1/corpus.json` is a synthetic JSON corpus of successive revision inventories. Block IDs are supplied by the fixture as stable identities; the replay does not infer identity from source text or invoke a clone detector. The transitions cover an existing pair whose blocks move and arrive in reversed endpoint order, a third copy that creates two pairs among blocks, pair removal and later reintroduction, and two new pairs in separate files.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-pair-churn-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test first matches unordered endpoint IDs one to one, then checks each result's current head coordinates and each endpoint's changed-line overlap flag independently. Six clean labels are replayed: 6 true positives, 0 false positives, and 0 misses (precision 1.0, recall 1.0). The moved, reversed existing pair is correctly not new. A negative control that treats it as new scores 0 true positives, 1 false positive, and 0 misses; the assertion rejects it. A separate deliberately empty prediction for a labeled new pair also fails the clean-score assertion.

Two fixtures are excluded from the clean denominator: conflicting coordinates for one block ID return `ambiguous_block_identity`, and an incomplete inventory returns `incomplete_snapshot`. The corpus measures only `compareCloneBlockRegressions` on these listed synthetic inputs. It does not measure stable identity assignment, detector accuracy, external corpora, production thresholds, or live analyzer execution. Production threshold selection and any external evaluation remain open owner decisions.
