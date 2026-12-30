# PipelineGuard config selection and cache replay

`pipeline-config-cache-replay.test.ts` composes
`runPipelinePackReportsWithConfig`, `createCachedToolPackExecutor`, and a shared
`MemoryToolResultStore` for actionlint, zizmor, and hadolint. Each declaration
pins its own version and SARIF normalizer. Synthetic repository and platform
catalog entries use distinct trusted SHA-256 configuration digests, while the
admitted blob digest stays the same across runs.

A same-repository run selects repository references and warms repository-keyed
bytes. A fork run selects platform references and executes all three tools
again, demonstrating that repository-configured output does not cross the
configuration digest boundary. An identical second fork run reuses the
platform bytes, but runs ingestion again with new artifact bindings, snapshot
receipts, selected references, and each tool's pinned version. The test then
omits one platform reference: that tool is unavailable and reaches neither
digest resolution nor execution or ingestion, while its available siblings
still ingest cache hits.

## Offline limits

The catalogs, digests, executor, and SARIF are synthetic and in memory. The
test runs no scanner binaries, provisions no storage, and makes no network or
GitHub calls. The pipeline runner passes the selected opaque configuration
reference to execution and ingestion receipts; the cache adapter receives
trusted digests from its injected resolver. Production callers must resolve
those references from the correct trusted source and bind them to the admitted
snapshot. This test does not establish sandbox behavior, production digest
authority, durable cache behavior, or live evidence persistence.
