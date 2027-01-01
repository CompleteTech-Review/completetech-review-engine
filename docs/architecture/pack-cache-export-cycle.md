# Pack cache export cycle

`packages/evidence/test/pack-cache-export-cycle.test.ts` connects
`runToolPackReport`, `createCachedToolPackExecutor`, `MemoryToolResultStore`,
and `deliverToolCacheReport` using only synthetic LCOV bytes and an in-memory
recording sink. Two active tools compete for a 64 byte output budget, while an
unused catalog tool verifies the null hit-rate case.

The cycle executes an alpha miss and beta miss, then starts a report delivery
whose acknowledgement remains pending. An alpha cache hit refreshes recency;
a later alpha miss evicts beta. Rejecting the pending acknowledgement reports
`sink_rejected` without changing runner ingestion or cached output. The test
then runs beta again and confirms the evicted tool executes a second time. A
second delivery captures the cumulative counters, eviction attribution,
retained byte count, and hit rates after that activity.

Each delivery is an immutable point-in-time snapshot taken when
`deliverToolCacheReport` is called. A pending sink does not hold a live view of
the store: later hits, misses, and evictions appear only in a subsequent
snapshot. Reports contain only catalog tool IDs, cumulative process-local
counters, hit rates, and retained/budget byte totals. The serialization check
excludes fixture tenant, review, artifact, snapshot, SHA, digest, configuration
reference, and report-content values.

## Offline limits

- The test covers an in-memory store, synthetic runner output, and a recording
  sink; it does not exercise production exporters, live telemetry, or sandboxed
  tool execution.
- The storage bound covers retained output bytes. Keys, map entries, counters,
  report objects, caller copies, and executor allocations are outside it.
- Delivery failure has no retry behavior in this seam. Trusted digest
  derivation and production cache/export configuration remain caller decisions.
