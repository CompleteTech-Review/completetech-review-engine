# Tool cache report

`createToolCacheReport` projects counters from a `MemoryToolResultStore` for a
caller supplied list of up to 128 trusted tool IDs. The caller chooses the IDs
from its trusted tool catalog. Each row contains hits, misses, capacity
evictions attributed to that tool, and hit rate (`hits / (hits + misses)`). A
tool with no lookups has a `null` hit rate. The report also includes retained
output bytes and the configured output byte budget from the store's own
accounting. Every report is an immutable point-in-time snapshot.

The projection is offline and does not export or retain keys, output bytes,
configuration references, tenant IDs or digests. The supplied IDs are trusted
labels and must be bounded by the caller's catalog. This report does not connect
to the execution runner or a telemetry backend.

Counters and entries live only as long as the store instance and reset when the
process or instance ends. The byte budget accounts for retained output bytes;
it excludes map entries, keys, counters, report objects, caller copies,
executor allocations and other process memory. Counter storage grows with
distinct tool IDs that are looked up or evicted, so callers should bound the
tool catalog and the store lifetime.
