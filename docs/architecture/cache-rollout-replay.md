# Cache rollout replay

`packages/evidence/test/cache-rollout-replay.test.ts` drives the real
`MemoryToolResultStore` and `createCachedToolPackExecutor` through a rolling
tool upgrade where two versions (`1.0.0` and `2.0.0`) of one tool (`scanner`)
are in use at once.

## Local command

```bash
pnpm --filter @ctr/evidence exec vitest run test/cache-rollout-replay.test.ts --maxWorkers=1
```

## What the test establishes

- **Overlapping versions under both completion orders (`old-then-new` and
  `new-then-old`)**: deferred executions for `1.0.0` and `2.0.0` with the same
  configuration and blob digests miss independently, execute once each, store
  under separate keys, and return their own exact bytes on subsequent hits.
- **Independent configuration changes and return**: changing
  `configurationRef` (and its resolved `configDigest`) while keeping
  `blobDigest` fixed misses and caches a separate entry. Returning to the
  earlier configuration hits the retained entry and refreshes its LRU recency.
- **Cross-tenant isolation with identical digests**: a second tenant supplying
  the same tool, version, configuration digest and blob digest misses
  independently, triggers LRU eviction of the oldest entry when at capacity,
  and never exposes its bytes to the first tenant.
- **Oversized replacement refusal**: an output larger than the store byte
  budget (while still within `maxReportBytes`) is returned to its caller without
  replacing or evicting existing cached entries and without incrementing
  eviction counters.
- **Late old-version completion safety**: a deferred `1.0.0` execution that
  resolves after the `2.0.0` entry has been populated, evicted by another tool
  (`audit`) and repopulated only writes to the `1.0.0` key. Subsequent hits for
  `2.0.0` continue to return the repopulated `2.0.0` bytes, and evictions are
  attributed to the evicted tool.
- **Independent concurrent misses and existing eviction policy**: concurrent
  misses for the same key each execute independently without coalescing,
  same-key replacement does not count as an eviction, and the last accepted
  output wins.

## Scope limits

These tests cover the offline in-memory store and opt-in executor adapter only.
They do not verify production sandbox execution, trusted digest derivation,
durable cache backends or an external metrics exporter.
