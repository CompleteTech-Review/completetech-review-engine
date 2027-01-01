# Cache worker interval aggregation

`aggregateWorkerToolCacheIntervals` provides an internal, offline rollup over
`ToolCacheIntervalMetrics` samples collected from independent worker
`MemoryToolResultStore` samplers for a single caller-designated interval.

## Behavior and invariants

- **Roster and catalog validation:** The caller supplies a valid `windowId`, a
  bounded non-empty `expectedWorkerIds` roster (1 to 128 unique IDs), and a
  bounded `trustedToolIds` catalog (0 to 128 unique, valid tool IDs matching
  `createToolCacheReport`). Every sample is checked against the roster, window
  ID, and exact tool catalog before aggregation finishes. Duplicate workers,
  unexpected workers, inconsistent windows, and mismatched or duplicate tool
  entries throw before any rollup is returned.
- **Count-derived rates:** For each tool in the trusted catalog, the rollup sums
  `hits`, `misses`, and `evictions` across all workers and computes `hitRate`
  from the summed counts (`hits / (hits + misses)`), returning `null` when total
  lookups are zero. Input `hitRate` fields are never read or averaged, so a
  high-volume worker and a low-volume worker with opposite hit rates combine
  with exact lookup weighting.
- **Safe arithmetic:** All counters, byte gauges, per-worker lookup sums, and
  cross-worker sums must be nonnegative safe integers. Any negative, non-integer,
  non-finite, or overflowing value throws a `RangeError`.
- **Separate point-in-time byte gauges:** `gauges` reports
  `totalRetainedOutputBytes`, `totalByteBudget`, `maxRetainedOutputBytes`,
  `maxByteBudget`, and `budgetExceeded` separately from interval `tools`
  counters. `budgetExceeded` is `true` if any individual worker exceeds its own
  `byteBudget`, even when aggregate fleet capacity has slack.
- **Incomplete participation vs. zero-lookup intervals:** If every expected
  worker reports a valid sample with zero lookups, the rollup returns
  `status: 'complete'` with zeroed tool counters and `hitRate: null`. If any
  expected worker is missing, the rollup returns `status: 'incomplete'` with
  `tools: null` and `gauges: null`, preventing partial data from being mistaken
  for a quiet interval.
- **No worker labels in output:** Returned rollup objects are deeply frozen and
  contain only counts (`expectedWorkerCount`, `reportedWorkerCount`,
  `missingWorkerCount`), `windowId`, per-tool entries, and aggregate byte
  gauges. Worker identities never appear in tool entries or serialized output.

## Scope and limits

This module is an internal seam in `@ctr/evidence` and is not exported from the
package entry point. Exporters (`deliverToolCacheReport`) and
`MemoryToolResultStore` eviction policy are unchanged. It operates purely on
in-memory samples for one interval and does not connect to a telemetry backend,
worker coordinator, or wall-clock scheduler.
