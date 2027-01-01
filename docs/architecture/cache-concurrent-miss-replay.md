# Concurrent cache miss replay semantics

This note records the offline behavior verified between
`createCachedToolPackExecutor` and `MemoryToolResultStore` when two callers miss
the same key before either execution completes.

## Observed concurrency semantics

- **No request coalescing.** Each caller checks `store.get(key)` synchronously
  and independently invokes the underlying executor on a miss. Two overlapping
  misses for the same key invoke the executor twice and record two misses.
- **Last successful write wins.** When both misses succeed with equivalent
  report bytes, each completion replaces the existing map entry for that key.
  Retained byte accounting matches a single entry
  (`store.bytesUsed === report.byteLength`), not two, and replacing the same key
  does not increment `evictions`.
- **Cancellation and failure do not retain bytes.** If a miss is cancelled via
  its `AbortSignal` (checked before digest resolution, before lookup, after
  lookup, and after executor settlement) or resolves with
  `{ status: 'failed' }`, the adapter returns `{ status: 'failed' }` and skips
  `store.put`. A cancelled or failed miss never overwrites or evicts a sibling
  that succeeded, regardless of settlement order.
- **Returned byte views are isolated from storage.** `MemoryToolResultStore.put`
  copies the supplied `Uint8Array` view's byte range before storing, and
  `MemoryToolResultStore.get` returns a fresh copy via `Uint8Array.from`.
  Mutating a returned byte view after either a miss or a hit leaves retained
  bytes unchanged.
- **Identity dimensions remain separate.** Keys include `tenantId`, `toolId`,
  `version`, `configDigest`, and `blobDigest`. Overlapping misses with different
  tenant or configuration identities store separate entries and hit
  independently.
- **Eviction under pressure follows LRU.** When a new key does not fit in the
  remaining byte budget, `MemoryToolResultStore` evicts the least recently used
  entries until the new value fits and increments `evictions` for the evicted
  tool.

## Metric denominators

`MemoryToolResultStore.metrics(toolId)` reports cumulative per-tool counters for
the life of the store instance:

- `hits`: number of `store.get` calls that found a retained entry.
- `misses`: number of `store.get` calls that did not find a retained entry.
  Concurrent overlapping misses each increment `misses` once.
- `evictions`: number of retained entries removed due to byte-budget pressure,
  attributed to the evicted entry's `toolId`. Same-key replacements do not count
  as evictions.

`createToolCacheReport` projects those counters into `hitRate`:

- `hitRate = hits / (hits + misses)` when `hits + misses > 0`.
- `hitRate = null` when a tool has zero lookups (`hits + misses === 0`).

Because concurrent misses record separate misses without coalescing, two
overlapping misses followed by one hit yield `hits = 1`, `misses = 2`, and
`hitRate = 1 / 3`.

## Scope and limits

These tests exercise the in-memory store with controlled deferred executors and
synthetic report bytes. They do not introduce request coalescing, change the
eviction policy, invoke a sandbox runner, or export metrics to an external
telemetry backend.
