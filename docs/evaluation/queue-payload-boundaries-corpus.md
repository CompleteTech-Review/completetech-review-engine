# Queue payload boundaries corpus v1

The [eight synthetic cases](../../fixtures/evaluation/queue-payload-boundaries-corpus-v1/corpus.json)
exercise [reviewQueueMessageSize](../architecture/queue-message-size-review.md) offline.
Each case stores its own classification and independently authored expected observations.
Run the replay from the repository root with

```sh
pnpm --filter @ctr/evidence exec vitest run test/queue-payload-boundaries-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Boundaries

A producer declaring 1 MiB fits both a 1,024 KiB broker limit and a 1,048,576 byte
consumer limit exactly. Two regressions lower just one limit to 1,048,575 bytes.
Only the stage with the lower limit should report an excess.

| Case                       | Expected result                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `converted-equality`       | Both limits fit after conversion.                                                                                  |
| `broker-one-byte-over`     | Only the broker is one byte short.                                                                                 |
| `consumer-one-byte-over`   | Only the consumer is one byte short.                                                                               |
| `overhead-equality`        | Adding 1 KiB at the broker or 1,024 bytes at the consumer to 1,023 KiB gives an exact fit at each stage.           |
| `independent-consumers`    | Both groups' `dispatch` consumers exceed their own limits by one byte. The broker and `pack` fit exactly.          |
| `same-name-other-scope`    | The west `orders` queue and its consumer exceed their limits. The east queue and consumer with the same names fit. |
| `different-representation` | The JSON producer and Protobuf consumer have incomparable declarations.                                            |
| `unknown-declarations`     | The broker maximum and consumer overhead are unknown.                                                              |

## Local results

The replay checks the exact ordered observations, including stage, queue scope and
name, consumer group and name, producer and downstream file and line, revision,
head SHA, code, explanation and `model_inferred` evidence level. It checks the
declared maxima and units for excesses and the reason for each unresolved observation.

Within each scored case, each observation can match one label exactly once. An
unmatched observation counts as an extra, including duplicates and findings on
clean controls. An unmatched label counts as a miss. Changing the consumer label
from line 24 to 25 or from revision `orders-v3` to `orders-v2` yields zero
matches, one miss and one extra in that case.

Four regressions and two clean controls produced **6 matches, 0 extras and 0 misses**.
Precision was 6 / (6 + 0 extras) = **1.00**. Recall was 6 / (6 + 0 misses) = **1.00**.
The last two cases produced three unresolved observations. Both cases are excluded
from scoring and from the clean count.

These results measure the helper on supplied declarations only. They establish
neither runtime delivery behavior nor ScaleArchitect model quality. The companion
evaluation corpus, owner-approved floor and regression gate remain separate work.
