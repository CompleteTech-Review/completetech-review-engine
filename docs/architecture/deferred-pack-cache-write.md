# Deferred cached pack writes

`runCachedToolPackReport` is an opt-in runner path that shares the existing
`ToolResultStore`, digest resolver and executor contracts. Cache hits still pass
through `runToolPackReport`, so the report is checked against that invocation's
byte limit and ingested with its own artifact binding, expiry and receipt.

On a miss, the existing cached executor reads through to the shared store but
writes into an independent per-invocation staging adapter. The runner first
normalizes and ingests the report. Only after the complete runner call succeeds
does the helper copy staged bytes into shared storage. Failed normalization,
ingestion, execution or cancellation therefore leaves no cache entry. Storage
rejection or error after ingestion is best effort and does not change the
successful report result. Root-dependent output remains excluded by the existing
cached executor before it reaches staging.

Each invocation owns its staged key and byte copy, so concurrent unrelated keys
cannot overwrite or publish one another's pending output. Concurrent misses for
the same key still execute independently; successful ingestion determines which
completion may update the shared entry. This is an in-memory offline seam. It
does not enable a production cache, alter durability or establish trusted digest
derivation or sandbox behavior.
