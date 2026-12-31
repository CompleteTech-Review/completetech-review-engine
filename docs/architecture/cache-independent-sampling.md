# Cache independent sampling evidence

The Vitest suite `packages/evidence/test/cache-independent-sampling.test.ts`
exercises multiple `createToolCacheIntervalSampler` instances observing a
shared `MemoryToolResultStore` over staggered, overlapping windows.

## What is verified

- **Independent observation windows:** Two samplers created at different points
  in time with overlapping fixed tool catalogs (`['shared', 'alpha', 'idle']`
  and `['shared', 'beta', 'idle']`) each track only deltas from their own
  previous snapshot.
- **Cross-catalog evictions and whole-store bytes:** Interleaved hits, misses,
  and evictions include an eviction triggered by a tool outside sampler A's
  catalog (`beta`) and an eviction triggered by an uncataloged tool (`outsider`)
  outside both catalogs. `retainedOutputBytes` and `byteBudget` always reflect
  the entire store, including retained bytes from tools outside a sampler's
  catalog.
- **Independent operation ledger:** Every `get` and `put` is mirrored into an
  array-backed LRU ledger. Each interval sample is checked for exact per-tool
  `hits`, `misses`, `evictions`, `hitRate` (`null` when lookups are zero),
  whole-store retained bytes, budget, and deep immutability (`Object.isFrozen`).
- **Final reconciliation:** Summing each sampler's interval deltas with its
  initial baseline matches `createToolCacheReport` and the ledger's cumulative
  totals, including idle intervals with zero deltas and `null` hit rates.
- **Non-interference with eviction order:** Running identical operation
  sequences on an observed store (with extra sampler and report reads between
  every step) and a control store (with no intermediate reads) produces the
  same return values, retained bytes, surviving entries, and final report.
- **Boundary budgets:** Dedicated cases cover a zero-byte budget (all writes
  refused, zero retained bytes) and an entry exactly at capacity (oversized
  writes refused without eviction, capacity-sized replacement by an uncataloged
  tool evicting the prior entry with `null` hit rate in an idle window).

## Scope and limits

These are offline unit tests against `MemoryToolResultStore`,
`createToolCacheIntervalSampler`, and `createToolCacheReport`. They do not
change cache eviction policy, runtime wiring, package exports, or telemetry
destinations. Production runner integration, durable storage, and live metrics
export remain outside this test seam.
