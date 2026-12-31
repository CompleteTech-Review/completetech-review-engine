# Queue partition skew corpus v1

`fixtures/evaluation/queue-partition-skew-corpus-v1/corpus.json` contains eight fictional cases for `reviewQueueConsumerPartitionFit`. Labels are authored from the snapshots and capacity inputs, independently of the helper output. The cases cover an aggregate fit that conceals two slow partitions, a balanced control with the same aggregate total load, exact lifetime equality, a visible aggregate shortfall, an expired partition, partial inventory, unknown age and missing capacity. No queue traffic is simulated.

The focused Vitest replay calls the existing evidence implementation with normalized input and matches every partition outcome one to one by case ID, partition ID and outcome. It checks exact case coverage, shortfall partition IDs and `concealedShortfall` separately. A deliberately changed label must produce a false positive and a miss. Shuffled partition rows must produce identical outcomes.

Scores are local corpus measurements, not a model quality estimate or a floor. Shortfall, clean (`within-retention` or `empty-queue`) and inconclusive (`age-unknown`, `capacity-missing` or `already-expired`) outcomes are reported separately with true positives, false positives, misses, precision and recall. The concealed shortfall indicator reports its true positive, false positive, false negative and true negative counts. The complete fixture is synthetic and does not establish real broker inventory, disjointness, throughput or message loss.

Run from the repository root after installing dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/queue-partition-skew-corpus.test.ts --maxWorkers=1
```

This focused test imports the existing helper implementation directly from the evidence source. The package root currently does not export `reviewQueueConsumerPartitionFit`; adding a production export is outside this corpus-only change.
