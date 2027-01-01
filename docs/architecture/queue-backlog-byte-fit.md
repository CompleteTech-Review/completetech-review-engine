# Offline queue backlog byte fit review

`reviewQueueBacklogByteFit` is an internal, bounded offline helper in `@ctr/evidence`. A caller supplies normalized `before` and `after` backlog snapshots for the same scoped queue. The helper combines explicitly supplied cohort message counts with exact per-message bytes and stated per-message storage overhead, then compares each total to the corresponding declared byte capacity limit.

## Input contract

- `headSha` is a 40-character lowercase hexadecimal commit ID. `before` and `after` snapshots must refer to the exact same `queue.scope` and `queue.name`; their `revision` values may differ across a change.
- Each snapshot declares `capacity`, `representation`, `cohortCoverage` (`complete`, `partial`, or `unknown`), source location (`file` and optional positive `line`), and up to 1,000 `cohorts`.
- Each cohort has a unique non-empty `id` within its snapshot, a source `location`, a non-negative safe integer `messageCount`, `bytesPerMessage`, `representation`, and per-message storage `overhead` (`known` or `unknown`). Duplicate cohort IDs are rejected.
- Every byte amount uses an explicit `bytes`, `KiB`, `MiB`, or `GiB` unit and a non-negative safe integer value. Inherited object keys and unsupported units are rejected.
- Unexpected keys (including `maximum` or `maxPayloadSize`) are rejected. The helper never substitutes a maximum payload size for actual per-message occupancy.

## Comparison and limits

All products and sums use exact `BigInt` integer arithmetic with no rounding or overflow, and byte totals/excesses are returned as JSON-serializable decimal strings. For each snapshot:

`totalBytes = sum(messageCount * (bytesPerMessage + overhead))`

Exact equality (`totalBytes === capacityBytes`) is accepted as `within-capacity`. When `before` fits within its declared limit and `after` strictly exceeds its declared limit (whether from cohort growth or capacity shrinkage), the helper reports `new-excess` and `newExcessBytes`. When both exceed their declared limits, it reports `pre-existing-excess` and `excessDeltaBytes`.

Missing cohort coverage (`partial` or `unknown`), mixed representations (within a snapshot or between `before` and `after`), unknown capacity, unknown per-message bytes, or unknown storage overhead produce `inconclusive` results with sorted reason codes. Results are independent of caller cohort input order, retain source coordinates and `headSha`, and carry only `model_inferred` evidence.

This helper compares caller-supplied declarations only. It does not parse configuration files, inspect payloads, query brokers, collect runtime telemetry, or claim that a backlog will or will not fit in production.
