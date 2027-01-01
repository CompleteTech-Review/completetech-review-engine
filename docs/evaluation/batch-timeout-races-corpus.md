# Queue batch timeout race corpus v1

The versioned synthetic cases in `fixtures/evaluation/batch-timeout-races-corpus-v1/corpus.json` measure `reviewQueueBatchFillTime` at the flush boundary. They use the existing helper unchanged. Cases include a timeout one millisecond before the required final arrival, an exact tie, a timeout one millisecond after fill, batch size one, equal queue names in separate scopes, incomplete settings, and a batch-size/interval product beyond safe `Number` precision. Each case is hand-labeled with its classification and, when available, exact decimal timing and strict-before-timeout count. Seeded cases cover boundary and incomplete-setting risks; clean cases cover successful fill and independent scopes.

Run from the repository root after installing dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/batch-timeout-races-corpus.test.ts --maxWorkers=1
```

The test matches observations to labels one to one within each case by scope, queue name, revision, classification, and exact reported values. Extra observations are false positives; unmatched labels are misses. Across 9 labeled observations, the current result is 9 true positives, 0 false positives, and 0 misses: precision is 9/(9+0) = 1 and recall is 9/(9+0) = 1. A deliberately perturbed tie label produces 0 true positives, 1 false positive, and 1 miss, with precision and recall both 0. The corpus has 5 seeded cases and 2 clean cases.

This deterministic offline replay measures the helper's classification arithmetic only. It does not measure a model, broker scheduling, queue throughput, or production behavior. It sets no quality floor and changes no external dataset or CI gate; those acceptance criteria remain open for the evaluation owners and the dependent harness and quality-target work.
