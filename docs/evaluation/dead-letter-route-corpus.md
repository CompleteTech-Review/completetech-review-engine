# Queue dead-letter route corpus v1

This small synthetic corpus evaluates the offline `reviewQueueDeadLetterCoverage` review against caller supplied settings, requirements and inventory. Stable case IDs cover a dropped required route, a self route, a cycle spanning three queue identities, a repaired revision at the exact allowed delivery limit, and the same absent destination under complete and partial inventory. The cycle has one expected diagnostic. Queue labels include both scope and name so queues that reuse a name remain distinct.

Expected labels are authored from each case's input. The test matches case ID, diagnostic code and full queue identity one to one. Unmatched output is an extra (false positive); an unmatched expected label is a miss (false negative). Precision is TP/(TP+FP) and recall is TP/(TP+misses), with an empty denominator defined as 1. The test perturbs one expected code to require one extra and one miss, and checks that duplicate observations count as extras. Corpus v1 currently scores 4 true positives, 0 extras, 0 misses, precision 1 and recall 1. The repaired exact-limit and partial-inventory cases have no expected diagnostic.

Run from the repository root after installing dependencies:

```sh
pnpm --filter @ctr/review exec vitest run test/dead-letter-route-corpus.test.ts --maxWorkers=1
```

This evaluates synthetic normalized input only. It makes no broker connection, simulates no deliveries, and does not estimate production quality or set a release threshold. It does not add an external evaluation dataset or change production code. Binding normalized inputs and inventory completeness to a real reviewed head remains the caller's responsibility; any production evaluation floor requires an owner decision.
