---
'@ctr/evidence': minor
---

Add an internal offline `createToolCacheIntervalSampler` helper in `@ctr/evidence` that computes per-tool interval deltas (`hits`, `misses`, `evictions`, and recomputed `hitRate`, or `null` when idle) across consecutive `createToolCacheReport` snapshots of the same `MemoryToolResultStore` and fixed trusted catalog. It preserves `retainedOutputBytes` and `byteBudget` as point-in-time values, returns frozen snapshots, refuses counter regression or unsafe arithmetic without advancing the baseline, and never exposes cache keys or raw output.
