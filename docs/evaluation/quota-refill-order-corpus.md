# Retry quota refill order corpus v1

The [corpus](../../fixtures/evaluation/quota-refill-order-corpus-v1/corpus.json)
contains 13 synthetic sequences for the existing
[`assessRetryQuotaRefillBoundaries` helper](../architecture/retry-quota-refill-boundaries.md).
Each sequence carries a hand-written label for the first deficit, the remaining
balance on success, or the reason the evidence is inconclusive.

## Timing and balance

In the paired sequences, a warmup leaves 3 units. At tick 10, `list`, `read`
and `write` need 5 together. A final demand needs 1 at tick 12. Only the timing
of a 3-unit refill changes.

| Refill timing              | Expected outcome                           |
| -------------------------- | ------------------------------------------ |
| Tick 9                     | Fits, ending balance 0                     |
| Tick 10, before the batch  | Fits, ending balance 0                     |
| Tick 10, after the batch   | Short by 2 at tick 10                      |
| Tick 11                    | Short by 2 at tick 10                      |
| Tick 10, order unspecified | Unknown because the timestamp is ambiguous |

Splitting the refill between conflicting orders also makes the result unknown.
In the clipping case, two refills add 4 to a balance of 4, capped at 5. Spending
4 leaves 1 for `save` and `sync`, which need 2 at tick 12. The demand at tick 15
would exceed even a full bucket by 1. Only tick 12 earns credit.

Other cases cover an empty bucket at tick zero, an after-batch refill available
to the next demand, and a missing refill source. At `Number.MAX_SAFE_INTEGER`,
both the refill sum and simultaneous demand sum fit exactly. Increasing either
sum by one gives unsafe arithmetic, even when clipping could hide the overflow.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/quota-refill-order-corpus.test.ts test/retry-quota-refill-boundaries.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The helper returns operations for the entire sequence. The suite joins their
IDs to input timestamps and compares the complete sorted ID set at the reported
first deficit, without choosing a losing caller. It checks each label again with
reversed demands and counts the original sequence once.

The local run matched all 4 deficits and all 4 sufficient cases. The 5 unknowns
(2 ambiguous timestamps, 2 unsafe sums and 1 missing source) were checked
separately and excluded from both denominators. Within each scored case, an exact
match requires the timestamp, shortfall and every competing ID. An unmatched
prediction counts as a false positive and an unmatched label counts as a miss.

- Precision was 4 exact matches / 4 predicted deficits = 1.0 (0 false positives).
- Recall was 4 exact matches / 4 labeled deficits = 1.0 (0 misses).

Dropping one competitor, changing the shortfall or moving the result to the
later batch each yielded 0 matches, 1 false positive and 1 miss in isolation.

These measurements apply only to the normalized synthetic inputs. Live retry
behavior, external corpus evaluation and full ResilienceGuard performance remain
unmeasured here. This work leaves quality floors and release gates unchanged.
