# Log consumer field alternative rollout corpus

Version 1 is [`fixtures/evaluation/log-alternative-rollout-corpus-v1/corpus.json`](../../fixtures/evaluation/log-alternative-rollout-corpus-v1/corpus.json). The focused replay calls `compareLogConsumerFieldAlternatives` across successive synthetic inventories: required `oldName`, required dual writes, replacement only, an optional replacement, a wrong primitive, incompatible nullability, and a removed event. It tracks an old-only consumer and a dual-reading consumer independently, plus a mandatory group whose two alternatives become optional. The latter remains unsatisfied because neither optional declaration guarantees emission.

The fixture stores complete diagnostic identities independently for each transition. Matching is one to one across code, consumer, consumer schema version, group, event, and transition state. Six complete transitions yield 17 true positives, 0 false positives, and 0 false negatives: local precision is `17/17 = 1.00` and recall is `17/17 = 1.00`. Changing one replayed label's state produces 16 true positives, 1 extra, and 1 miss: precision and recall are each `16/17 = 0.94`. The partial after inventory is one unavailable, inconclusive case; it is excluded from both complete-case denominators.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/log-alternative-rollout-corpus.test.ts --maxWorkers=1
```

These are local synthetic classifications of caller-supplied schema declarations and consumer expectations. They do not establish runtime payload behavior, external evaluation performance, or a quality floor.
