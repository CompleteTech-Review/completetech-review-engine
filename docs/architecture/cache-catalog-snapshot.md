# Cache catalog snapshot

`createToolCacheReport` previously validated `trustedToolIds` by iterating with
`for...of` and then called `trustedToolIds.map(...)` to query `store.metrics`.
Between those two passes, an index accessor with changing values or a mutation
triggered during the first `store.metrics` call could supply a different,
unvalidated, duplicate, or out-of-order ID for lookup.

## Snapshot contract

Before querying the store, `createToolCacheReport`:

1. Verifies `Array.isArray(trustedToolIds)`.
2. Reads `trustedToolIds.length` once and rejects values that are not integers
   in `0..128` with `RangeError`.
3. Walks indices `0` through `length - 1`, requiring each slot to be an own
   property (`Object.hasOwn(trustedToolIds, index)`) so sparse holes and
   inherited prototype entries are rejected with `TypeError`.
4. Reads each slot once into a local primitive string variable, rejects
   non-strings (including boxed `String` objects), strings longer than 64
   characters, and strings that do not match `/^[a-z0-9]+(?:-[a-z0-9]+)*$/u`
   with `TypeError`.
5. Rejects duplicates with `TypeError` and appends each verified ID to a fresh
   dense local array in the caller's catalog order.
6. Queries `store.metrics(toolId)` exclusively over that verified local copy,
   leaving `trustedToolIds` unread for the rest of the call.

Byte accounting (`retainedOutputBytes`, `byteBudget`) and all public report
fields (`tools`, `toolId`, `hits`, `misses`, `evictions`, `hitRate`) remain
unchanged, and unused tools retain `hitRate: null`. `deliverToolCacheReport`
calls `createToolCacheReport` before invoking its sink, so invalid catalogs
never reach the sink.

## Input assumptions and limits

- **Caller catalog trust:** Uniqueness, bounds, density, primitive type, and
  syntax checks prevent inconsistent reads of the input array, but they do not
  prove a tool ID belongs to an authorized catalog; the caller remains
  responsible for supplying IDs from its trusted catalog.
- **Own-property check:** Sparse arrays and arrays relying on inherited index
  properties are rejected rather than coerced or skipped.
- **Store consistency:** The snapshot isolates the tool ID list from caller
  mutation and changing index accessors, not from concurrent mutations inside a
  custom `store` implementation during the `metrics` loop.
- **In-memory offline scope:** Counters remain process-local to the
  `MemoryToolResultStore` instance. Byte accounting covers retained output bytes
  only and excludes map entries, keys, counters, report objects, caller copies,
  and other process memory. This module does not wire to a live runner,
  telemetry backend, or durable storage.
