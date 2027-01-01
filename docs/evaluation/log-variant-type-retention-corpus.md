# SignalWatch log variant type retention corpus v1

The five synthetic cases in
[`corpus.json`](../../fixtures/evaluation/log-variant-type-retention-corpus-v1/corpus.json)
replay [`compareLogFieldTypeVariantLoss`](../architecture/log-field-type-variant-loss.md).
In every case the consumer accepts the same union of types for each field across
the variants of `payment`. Comparing only that union would miss the losses.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-variant-type-retention-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

| Case                     | Change                                                                                                                                         | Observed result                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `retained-producer-swap` | The consumer swaps `code` from number to string on `card` and from string to number on `wire`. The producer keeps emitting the original types. | 2 `lost-accepted-type` witnesses           |
| `coordinated-swap`       | Both sides make the same swap. Each producer variant stops emitting its old type.                                                              | 2 `producer-stopped-type` witnesses        |
| `multiple-field-losses`  | The consumer drops string and null from `card.amount` and string from `card.reference`. The `wire` variant still accepts all three.            | 3 `lost-accepted-type` witnesses           |
| `unsupported-before`     | The consumer already rejected numeric `card.code`. It drops null, which the producer only starts emitting in the new revision.                 | 0 diagnostics                              |
| `incomplete-producer`    | The producer inventory for the new revision is incomplete during the same consumer swap.                                                       | 1 inconclusive case, excluded from scoring |

The test checks all four producer and consumer versions, validator version,
status and evidence level against literal expectations. Within each complete
case, each observation can consume one hand-written label matching the code,
event, discriminator value, path segments, witness type and evidence level.
An unmatched observation is an extra and an unmatched label is a miss.

Across four complete cases, all **7** labels matched with **0 extras** and
**0 misses**. Five describe consumer losses and two describe coordinated stops.
Precision was 7/(7+0) = **1.00** and recall was 7/(7+0) = **1.00**.

Changing just the expected `card.code` witness from number to boolean in the
retained producer swap gave 1 match, 1 extra and 1 miss. Precision and recall
for that case both fell to **0.50**. Duplicating one observation in the
coordinated swap gave 1 extra, while duplicating one label gave 1 miss.

These measurements cover normalized local declarations only. External corpus
replay, the owner-set SignalWatch quality floor and the regression gate remain
open under #820.
