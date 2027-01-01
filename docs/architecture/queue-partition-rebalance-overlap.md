# Offline queue partition rebalance overlap

`assessQueuePartitionRebalanceOverlap` compares declared per-partition consumer ownership intervals across `base` and `head` revisions within a single finite caller-provided timeline window `[startMs, endMs)`. It is internal to `@ctr/evidence` and is not re-exported from the package entry point.

## Scope and applicability

The caller supplies normalized, half-open assignment intervals (`startMs < endMs`) on one shared integer timeline for both revisions. Both revisions must share the same queue identity (`scope` and `name`).

Analysis runs only when both revisions explicitly declare `ownershipMode: 'single-active-consumer'`. When either revision declares `'multi-consumer'` or `'unspecified'`, the helper returns `status: 'not-applicable'` with no inferred partition findings.

## Normalization and sweep algorithm

For each partition in the sorted union of `base` and `head`:

1. If the partition is missing from either revision or declares `schedule: 'partial'` on either side, it is marked `status: 'incomplete-schedule'` with the corresponding `scheduleCoverage`. No unowned gaps or regressions are inferred from incomplete schedules.
2. Intervals are clipped to the finite handoff window.
3. Adjacent or overlapping intervals belonging to the same owner are merged before overlap detection, so repeated ownership by one consumer does not produce a multi-consumer overlap.
4. A sorted endpoint event sweep identifies unowned intervals (`active.size === 0`) and overlapping-owner segments (`active.size > 1`) with sorted unique owner lists. Work is bounded by the number of declared intervals (`O(n log n)`), never by the duration of the window.
5. `newUnowned` and `newOverlaps` are computed via linear two-pointer subtraction (`head \ base`), separating newly introduced regressions from pre-existing conditions.

## Input bounds

- Window and interval coordinates must be safe integers with `startMs < endMs`.
- Window span (`endMs - startMs`) must fit in a safe integer.
- Queue `scope`, `name`, `revision`, `partitionId`, and `owner` must be non-empty strings up to 256 characters after trimming.
- At most `128` partitions per revision (`QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS`).
- At most `256` intervals per partition (`QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION`).
- At most `2048` intervals total across `base` and `head` (`QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS`).
- Duplicate `partitionId` values within a revision and unexpected or missing object fields are rejected.

## Evidence limitations

All outputs carry `evidenceLevel: 'model_inferred'`. Findings compare declared schedule intervals on a caller-supplied timeline; they do not inspect a live broker, prove that a declared schedule is complete or actually executed, or make any claim about actual message delivery, duplication, loss, ordering, or rebalance latency.

Focused behavior is covered by `packages/evidence/test/queue-partition-rebalance-overlap.test.ts`.
