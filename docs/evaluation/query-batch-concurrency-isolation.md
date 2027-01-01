# Query batching and dispatch concurrency isolation

Version 1 is [`fixtures/evaluation/query-batch-concurrency-isolation-v1/corpus.json`](../../fixtures/evaluation/query-batch-concurrency-isolation-v1/corpus.json), replayed by [`query-batch-concurrency-isolation.test.ts`](../../packages/evidence/test/query-batch-concurrency-isolation.test.ts). Each case uses the same paired normalized site inventory for `compareLoopQueryBatching` and `compareLoopQuerySerialization`, with independent item and work item counts. Expected site identities and before and after counts are labeled in the fixture. Coverage includes batch size and concurrency changes independently and together, opposite-direction changes, exact rounding boundaries, moved sites, repeated site identifiers scoped by function, clean cases, and unresolved limits.

The matching compares complete diagnostics one to one. Batching scores 3 true positives, 0 extras, and 0 misses: precision `3/3 = 1.00`, recall `3/3 = 1.00`. Dispatch serialization independently scores 4 true positives, 0 extras, and 0 misses: precision `4/4 = 1.00`, recall `4/4 = 1.00`. The unresolved case is counted separately as indeterminate for each comparator and excluded from both score denominators. Keeping these scores separate means a batching match cannot make up for a missed dispatch-wave finding.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/query-batch-concurrency-isolation.test.ts --maxWorkers=1
```

This is a local synthetic replay of caller-normalized policy values. Results are `model_inferred`; request and wave counts are calculated from supplied values. The corpus does not observe latency, establish production performance, measure external agent quality, set an owner-approved floor, or change a production gate.
