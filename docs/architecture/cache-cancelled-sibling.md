# Cancellation with overlapping cache misses

`createCachedToolPackExecutor` runs concurrent misses independently. If one run
is cancelled while its executor is pending, a successful sibling may still
populate the shared key. The cancelled callback must not replace those bytes
when it later settles, and its runner invocation must not ingest them. Each
runner keeps its own artifact binding, including a later cache hit.

The focused executor tests hold both misses with deferred promises and control
their settlement order. They verify that the sibling's bytes survive whether
the cancelled callback settles before or after it, and check the resulting hit,
miss, and eviction metrics without timing sleeps. Cache replacement still
follows successful completion order for non-cancelled executions; no in-flight
request coalescing is implied.
