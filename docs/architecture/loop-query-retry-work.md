# Loop query retry work

`compareLoopQueryRetryWork` quantifies how moving retry scope from individual
batch requests (`batch`) to whole-loop replay (`loop`) changes the maximum
number of dispatched read calls for a repeated data-access site. It accepts
caller-normalized observations with stable function and site identities, display
names, source paths and lines, multiplicity, explicit finite batch sizes, retry
scope, and maximum attempts including the first. The caller also supplies a
shared non-negative item count and a 1-based failing batch index representing
the single batch that fails on the first `maxAttempts - 1` attempts before
succeeding on attempt `maxAttempts`.

## Model

For a known item count `N` and batch size `B`, the number of batches is computed
with exact ceiling division:

```text
batchCount = N === 0 ? 0 : ceil(N / B)
```

For a valid failing batch index `k` (`1 <= k <= batchCount`) where all earlier
batches `1 .. k - 1` succeed and all later batches `k + 1 .. batchCount` succeed
on their first attempt:

- **Batch retry (`retryScope: 'batch'`):** batches `1 .. k - 1` run once, batch
  `k` runs `maxAttempts` times, and batches `k + 1 .. batchCount` run once, for
  `batchCount + (maxAttempts - 1)` total calls.
- **Whole-loop replay (`retryScope: 'loop'`):** each of the first
  `maxAttempts - 1` attempts runs batches `1 .. k` and then replays from batch
  `1`, and the final attempt runs all `batchCount` batches, for
  `(maxAttempts - 1) * k + batchCount` total calls.
- **Excess dispatched reads:** `(maxAttempts - 1) * (k - 1)`.

All arithmetic uses `BigInt`, and reported call counts, `batchCount`, and
`excessCalls` are exact base-10 integer strings so totals beyond JavaScript's
safe integer range are never rounded.

## Behavior and limits

Only matched repeated sites present in both complete snapshots with the same
stable function and site identities are compared. A diagnostic
(`retry-replay-work-increased`) is emitted when retry scope moves from `batch`
to `loop` with equal declared batch size and attempt count and positive excess
calls, ordered deterministically by site key.

- First-batch failures (`k === 1`) and single-attempt budgets
  (`maxAttempts === 1`) produce zero excess reads and no diagnostic.
- Partial tail batches are included in `batchCount` via ceiling division.
- Incomplete snapshots, missing item counts, missing failing batch indices,
  unresolved batch sizes, unknown retry scopes, unknown attempt counts, or
  mismatched batch sizes or attempt counts between revisions return
  `inconclusive`.
- Impossible failing batch indices (`k < 1`, `k > batchCount`, or any `k >= 1`
  for an empty workload), unsafe integers, duplicate site identities,
  contradictory function names, invalid file paths, and inventories larger than
  10,000 sites are rejected with an error.

Every result is `model_inferred`. This internal offline helper does not inspect
or execute code, measure or estimate observed latency, run SQL, or compute
provider costs. It leaves package exports, execution, UI, and policy unchanged.
Caller responsibilities include identity stability, accurate normalization of
batch sizes and retry scopes, and confirming whether the modeled single failing
batch scenario applies to the reviewed workload.
