# Offline queue prefetch memory fit

`reviewQueuePrefetchMemoryFit` compares caller-normalized queue consumer prefetch observations with an explicit byte budget for one process or channel in one replica. Each row is keyed by queue, consumer, replica, revision and source location, and supplies prefetch, maximum resident bytes per message, the number of independent prefetch windows, a prefetch window identity, and budget scope. A process budget is evaluated separately for each replica: replica count is never multiplied into one process's footprint.

For every distinct window, the worst-case footprint is `prefetch messages * maximum resident bytes per message * independent windows`. The helper uses `bigint` and returns exact footprint and excess values as decimal strings. Equality fits. Consumers sharing a normalized `per-channel` window identity count that window once; separate consumer windows are summed. The caller must normalize window identities and independent window counts correctly. An unbounded prefetch, unknown semantics, missing resident size, missing window count, and conflicting observations each have distinct outcomes. Mixed revisions are rejected.

The estimate is `model_inferred`: it assumes every configured prefetch slot can be occupied simultaneously and each resident message reaches the supplied maximum size. It excludes broker, transport, allocator, runtime and application overhead, and does not account for transient copies or traffic patterns. Therefore it is a configuration estimate, not a measured memory bound. The helper does not parse configuration, call a broker, simulate traffic or authenticate the supplied records and source locations.

Focused behavior is covered by `packages/evidence/test/queue-prefetch-memory-fit.test.ts`.
