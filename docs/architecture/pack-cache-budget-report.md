# Pack cache budget reporting test

`packages/evidence/test/pack-cache-budget-report.test.ts` exercises
`runToolPackReport`, `createCachedToolPackExecutor`, `MemoryToolResultStore`,
and `createToolCacheReport` together with a recording ingestion port and
synthetic root-independent LCOV bytes.

The test drives a small deterministic output-byte budget (80 bytes) with two
active tool IDs (`alpha`, `beta`) and one unused catalog entry (`unused`) across
misses, an intervening hit that refreshes LRU recency, eviction attributed to
the evicted tool, re-execution of the evicted entry, an oversized refused write
that leaves retained entries intact, and a final hit confirming retention. Each
snapshot is checked against independently calculated hit rates (including `null`
for the unused tool), retained output bytes, immutability, and absence of tenant
IDs, review/artifact/snapshot IDs, SHAs, configuration references, digests, and
report contents.

## Offline limits

- This verification runs entirely in memory with synthetic report bytes and a
  recording ingestion port. It does not exercise sandboxed tools, live storage,
  or a telemetry backend.
- No counters are manually incremented, and no new eviction policy or
  production runner wiring is introduced.
- `MemoryToolResultStore` counts only retained output bytes against its budget;
  map entries, keys, counters, report objects, caller copies, and executor
  allocations are outside that bound.
- Counters are process-local and reset with the store instance. Trusted digest
  derivation, tenant authorization, real tool determinism, durability, and
  production capacity or metrics export decisions remain open.
