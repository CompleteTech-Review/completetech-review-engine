# Consumer batch linger budget corpus

Version 1 is [`fixtures/evaluation/consumer-linger-budget-corpus-v1/corpus.json`](../../fixtures/evaluation/consumer-linger-budget-corpus-v1/corpus.json). It replays `reviewQueueBatchLingerFit` from `@ctr/evidence` using only this versioned JSON fixture. The ten cases cover linger that changes an individually fitting processing bound into an overrun, exact equality, a one millisecond excess, zero linger, same-named queues in separate scopes, consumers evaluated independently against the same allowance, a missing bound, a revision mismatch, and converted values beyond safe integer precision. Expected observations are authored in the fixture; the replay checks the exact scoped observation set one to one, including converted duration and excess strings.

The complete cases produce 5 true positives, 0 false positives, and 0 misses. Precision is `5/5 = 1.00`; recall is `5/5 = 1.00`. Three complete cases have no overrun label and are counted as clean. The missing processing bound is one inconclusive case, reported outside the precision and recall denominators. The mismatched revision is one rejected input and is also outside those denominators. A deliberately changed one millisecond excess label scores as 0 true positives, 1 false positive, and 1 miss.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/consumer-linger-budget-corpus.test.ts --maxWorkers=1
```

These are local synthetic classifications of caller-supplied policy values. They do not establish observed delivery failures or runtime traffic, and they are not an external evaluation, quality floor, or CI gate.
