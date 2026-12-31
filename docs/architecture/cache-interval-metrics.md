# Cache interval metrics

`createToolCacheIntervalSampler` provides an internal, offline interval view over
`createToolCacheReport` for a single `MemoryToolResultStore` and a fixed trusted
tool catalog. `createToolCacheReport` exports lifetime counters; the sampler
captures a baseline snapshot on creation and compares each subsequent snapshot
against the previous accepted snapshot.

For each tool in the fixed catalog, the sampler subtracts `hits`, `misses`, and
`evictions` between the two snapshots, recomputes `hitRate` from the interval
counts (`hits / (hits + misses)`), and returns `null` when the tool had no
lookups during the interval (including idle tools and tools that were evicted
without being looked up). `retainedOutputBytes` and `byteBudget` remain
point-in-time values from the end snapshot rather than deltas.

Every returned object, `tools` array, and entry is deeply frozen so later calls
to `sample()` cannot mutate earlier results. The sampler copies the validated
trusted tool IDs on creation, so later mutations to the caller's input array do
not affect subsequent snapshots.

## Input assumptions and invariants

- The caller supplies a trusted, bounded catalog of up to 128 unique, valid tool
  IDs, matching `createToolCacheReport` validation rules.
- Both snapshots in an interval are always read from the same
  `MemoryToolResultStore` instance and the same fixed catalog.
- Counters and byte fields must be nonnegative safe integers. Any counter
  regression (`current < previous`), non-safe-integer value, or unsafe interval
  sum (`hits + misses` beyond `Number.MAX_SAFE_INTEGER`) throws a `RangeError`
  without advancing the sampler's baseline snapshot.
- Output objects expose only `toolId`, interval counters, `hitRate`,
  `retainedOutputBytes`, and `byteBudget`. Cache keys, tenant IDs, tool
  versions, config digests, blob digests, and raw output bytes are never
  exposed.

## Scope and boundaries

This module is an internal seam in `@ctr/evidence` and is not exported from the
package entry point. It does not change `deliverToolCacheReport` or
`MemoryToolResultStore` eviction behavior, and it does not connect to a runner
or telemetry backend. Counts are process-local and reset with the store
instance.
