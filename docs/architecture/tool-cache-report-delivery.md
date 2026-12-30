# Tool cache report delivery

`deliverToolCacheReport` is an internal offline adapter that snapshots
`createToolCacheReport` for a caller-supplied trusted tool catalog and hands the
immutable report to an injected asynchronous sink (`ToolCacheReportSink`).

## Contract

- Validates that `sink` is a function before reading the store.
- Calls `createToolCacheReport(store, trustedToolIds)` before invoking `sink`.
  Invalid catalog inputs (non-array, more than 128 entries, malformed IDs, or
  duplicate IDs) throw `RangeError` or `TypeError` and never reach the sink.
- Passes the frozen point-in-time `ToolCacheReport` to `sink`. Concurrent cache
  hits, misses, and evictions while the sink promise is pending do not mutate
  the in-flight snapshot; a subsequent call observes the updated counters and
  unused tools continue to report `hitRate: null`.
- Returns a frozen discriminated result:
  - `{ status: 'delivered', report }` when the sink resolves.
  - `{ status: 'failed', reason: 'sink_rejected', report }` when the sink
    rejects or throws synchronously, without exposing exception text.
- Does not mutate `MemoryToolResultStore` or alter cached outputs, eviction
  order, or counters.

## Offline limits

- This module is an internal seam and is not exported from `@ctr/evidence`.
- It does not wire to a live telemetry or monitoring backend, runner loop,
  scheduler, retry queue, or durable storage.
- Delivery failures are reported to the caller; there is no automatic retry,
  backoff, or dead-letter handling.
- Counters remain process-local and bounded only by the lifetime of the
  `MemoryToolResultStore` instance and the caller's trusted tool catalog.
