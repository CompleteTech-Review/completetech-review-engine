# Cache tenant eviction replay

The offline Vitest suite in
`packages/evidence/test/cache-tenant-eviction-replay.test.ts` verifies tenant
separation in `MemoryToolResultStore` and `getOrExecuteToolResult` under a small
byte budget (12 bytes) while every tenant uses the exact same `toolId`,
`version`, `configDigest` and `blobDigest`.

## Fixture

- All three synthetic tenants (`tenant-alpha`, `tenant-beta`, `tenant-gamma`)
  share `tenant-replay-tool`, version `1.0.0`, and fixed 64-hex synthetic config
  and blob digests.
- Each operation supplies distinctive synthetic UTF-8 output bytes so any
  cross-tenant reuse fails byte comparison immediately.
- An independent array-backed LRU model (`ReferenceTenantLruModel`, oldest entry
  at index `0`) mirrors the documented contract in
  [tool-result-cache.md](tool-result-cache.md) and
  [tool-cache-report.md](tool-cache-report.md).
- After every step the suite compares:
  - total execution count,
  - returned output bytes,
  - `bytesUsed` against the byte budget,
  - `store.metrics(toolId)` (`hits`, `misses`, `evictions`), and
  - the frozen `createToolCacheReport` projection (`hitRate`,
    `retainedOutputBytes`, `byteBudget`).

## Covered replay sequence

1. Two misses fill most of the budget (`tenant-alpha`, `tenant-beta`).
2. A cache hit on `tenant-alpha` skips execution and refreshes its recency.
3. A third tenant (`tenant-gamma`) misses and evicts `tenant-beta`, leaving
   `tenant-alpha` retained.
4. A later hit on `tenant-alpha` and miss on `tenant-beta` confirm eviction
   order and per-tool attribution.
5. Direct replacement of `tenant-alpha` with a smaller result frees bytes without
   counting as an eviction; a larger replacement evicts `tenant-beta`.
6. Oversized writes (both direct `put` and `getOrExecuteToolResult`) are refused
   without evicting `tenant-alpha` or retaining the oversized payload.
7. Concurrent misses for two tenants sharing identical key dimensions execute
   independently and return each tenant's own cached bytes on subsequent hits.
8. Every exported `createToolCacheReport` snapshot is checked for exact keys,
   immutability, and the absence of tenant IDs, config/blob digests, and raw
   output strings.

## Limits

- Uses only in-memory synthetic fixtures; no real scanners, storage backends,
  sandbox runner wiring, or live metrics exporter are exercised.
- Tests synchronous single-isolate store behavior and does not cover durability,
  multi-process coordination, or memory overhead outside retained output bytes.
- Production code is unchanged; trusted tenant authentication, authorization,
  and digest derivation remain caller responsibilities outside this seam.
