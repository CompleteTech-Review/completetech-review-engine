# Cache eviction trace verification

The unit test file `packages/evidence/test/cache-eviction-trace.test.ts` checks
`MemoryToolResultStore` and `createToolCacheReport` against an independent,
array-backed LRU reference model over deterministic mixed operations.

Each trace uses multiple tenants, tools, versions, configuration digests and
blob digests with small output-byte budgets:

- A zero-byte budget where every write is refused and retained bytes remain
  zero.
- An exact-capacity trace that fills the budget, refreshes recency on a hit,
  misses on version and configuration changes, replaces an entry with larger and
  smaller sizes, refuses oversized and empty writes without evicting survivors,
  and fills the entire budget with a single entry.
- Reproducible seeded sequences with budgets of 3, 5 and 8 bytes that
  interleave hits, misses, replacements and refused writes.

After every step, the test compares the returned bytes (or write result),
`bytesUsed` against both the reference model and `byteBudget`, and the full
`createToolCacheReport` output (retained byte total, budget, per-tool hits,
misses, evictions and hit rates). Returned buffers are mutated after checking
to confirm the store returns copies. Each trace ends by reading every key in the
pool to prove the exact surviving entries and verifies that an idle tool keeps a
`null` hit rate with zero counters.

Failures report the trace label, byte budget and the last 12 operations so the
failing sequence can be reproduced directly.

These are ordinary offline unit tests. They do not exercise a sandbox, clock,
durability layer or metrics export service. Production runner wiring, trusted
digest derivation and real telemetry export remain outside this test seam.
