# Cache interval rollup replay

`packages/evidence/test/cache-interval-rollup-replay.test.ts` cross-checks
`createToolCacheIntervalSampler` against cumulative `deliverToolCacheReport`
snapshots over a deterministic mixed workload on `MemoryToolResultStore`.

## Scenario

Both tests seed a nonempty baseline (hits, misses, and retained bytes across
multiple tools) before capturing the baseline report and creating the sampler.
The replay then runs five intervals against a 12-byte budget and fixed catalog
`['alpha', 'beta', 'gamma', 'unused']`:

1. **Tenant-separated burst:** Hits on `alpha` for `tenant-a`, a miss and hit on
   the same tool/version/config/blob for `tenant-b`, and a failed execution miss
   on `beta`.
2. **Idle interval:** No lookups, inserts, or evictions.
3. **Replacement and eviction:** Replacing an existing key shrinks its byte size
   and refreshes its recency without counting a hit, miss, or eviction; the next
   insert evicts the oldest entry (`beta`).
4. **Unequal high-hit burst:** Nine hits and one miss on `alpha` (10 lookups).
5. **Rejected delivery and later success:** A hit refreshes `gamma`, a delivery
   to a rejecting sink returns `{ status: 'failed', reason: 'sink_rejected' }`
   without exposing error text, a new `beta` insert evicts `alpha` for
   `tenant-b`, and a later delivery succeeds.

## Reconciliation invariants

- **Additive counters:** For every tool, the sum of interval `hits`, `misses`,
  and `evictions` equals the difference between the final and baseline
  cumulative reports.
- **Lookup-weighted hit rate:** Overall hit rate over a span must be computed as
  `sum(hits) / (sum(hits) + sum(misses))`. Averaging non-null per-interval hit
  rates produces a different value because interval sizes are unequal (for
  `alpha`, interval rates `2/3` and `9/10` average to `0.7833`, while the
  lookup-weighted rate matching the cumulative delta is `11/13 ≈ 0.8462`).
- **Point-in-time bytes:** `retainedOutputBytes` is an observation at the end
  of each interval, not a delta. It stays at `12` during the idle interval, and
  summing it across intervals (`60`) matches neither the final retained bytes
  (`12`) nor the baseline-to-final difference (`2`).
- **Non-interference:** Running the same workload with sampling and a rejected
  delivery versus an unobserved control store produces identical byte usage,
  cumulative counters, and surviving cache entries (eviction order).

## Offline limits

This replay uses only the in-memory `MemoryToolResultStore`, synthetic byte
payloads, and local sink functions. It does not connect to a telemetry backend,
runner loop, durable cache, or wall-clock scheduler.
