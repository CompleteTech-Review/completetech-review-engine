# Cache sink overlap replay

`packages/evidence/test/cache-sink-overlap-replay.test.ts` replays two
overlapping `deliverToolCacheReport` calls against a real
`MemoryToolResultStore` (6-byte budget) using only deferred promises and
deterministic local byte fixtures. Production behavior is unchanged.

## What is verified

1. **Point-in-time snapshots across overlapping traffic:**
   - The store is seeded with `alpha`, `beta`, and `gamma` (2 bytes each) and
     warmed with an `alpha` hit so `beta` is oldest.
   - The first `deliverToolCacheReport` call opens a deferred sink that stays
     pending while cache traffic runs: a `beta` hit changes recency, a `delta`
     insert (3 bytes) evicts `gamma` and `alpha`, a `gamma` refill (2 bytes)
     evicts `beta`, a `delta` hit updates recency again, and an `alpha` insert
     (1 byte) refills the budget back to 6 bytes.
   - A second `deliverToolCacheReport` call captures the updated counters and
     resolves **before** the first sink rejects.
   - Both captured payloads are deeply frozen and match an independent
     per-tool operation ledger (`hits`, `misses`, `evictions`, `hitRate`,
     `retainedOutputBytes`, `byteBudget`), including idle tools
     (`hitRate: null`) and evictions charged to the evicted tool rather than the
     inserting tool.
2. **Export failure isolation:**
   - Both asynchronous rejection (with the first overlapping sink) and a
     synchronous sink throw return a frozen
     `{ status: 'failed', reason: 'sink_rejected', report }` without exposing
     sentinel exception text.
   - Neither failure resets counters, changes `bytesUsed` or `byteBudget`, or
     perturbs the next LRU eviction victim (`gamma` after the overlapping
     rejection; `beta` after the synchronous throw).

## Offline limits

- This replay exercises `MemoryToolResultStore`, `getOrExecuteToolResult`, and
  `deliverToolCacheReport` in one JavaScript isolate with synthetic byte arrays
  and deferred in-memory sinks.
- It does not test durable storage, multi-process or distributed cache
  coherency, runner integration, live telemetry export, retries, or backoff.
- Byte accounting covers retained output bytes only and excludes map overhead,
  keys, counters, report objects, and caller copies.
- The test does not establish live runner storage-bound compliance or
  production observability wiring for issue #370.
