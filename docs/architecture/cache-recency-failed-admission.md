# Cache recency across failed admissions

`packages/evidence/test/cache-recency-failed-admission.test.ts` exercises
`MemoryToolResultStore`, `getOrExecuteToolResult` and `createToolCacheReport`
against a small independent, array-backed LRU oracle ordered from oldest to
newest. No store, telemetry or eviction code is modified.

## What is verified

- **Interleaved warm-store trace (10-byte budget):** warms four tools (`alpha`,
  `beta`, `gamma`, `delta`) with offset byte views (`Buffer.subarray` and
  `Uint8Array` views with non-zero `byteOffset`), promotes the oldest entry on a
  successful hit, executes a failed miss (`{ status: 'failed' }`), rejects an
  oversized replacement of the oldest warm entry and an oversized miss from
  `getOrExecuteToolResult`, then inserts a 6-byte offset view that forces three
  evictions in strict LRU order. Survivors are identified via subsequent hits and
  execution counts, and evicted keys are confirmed via misses and re-execution.
- **Preserved payload and prior recency after refused replacements:** branches
  from the same full store state after rejecting both an oversized replacement
  and an empty replacement of the oldest entry. Branch A reads back the exact
  old payload without re-executing; Branch B inserts a new entry directly and
  proves the refused key remained the oldest eviction victim while the middle
  and newest entries survived.
- **Zero-budget control:** confirms a 0-byte `MemoryToolResultStore` refuses
  valid, failed, empty and offset-view admissions, leaves `retainedOutputBytes` at
  `0` with zero evictions, reports `0` hit rate for queried tools and `null` for
  idle tools, and re-executes on repeated lookups.
- **Offset byte-view snapshot isolation:** verifies the budget charges only
  `view.byteLength` and that mutating the caller's backing buffer after
  insertion does not affect retained bytes.

At every checkpoint, the suite reconciles `bytesUsed`, `byteBudget`, per-tool
`hits`, `misses`, `evictions`, `hitRate`, and per-tool eviction deltas against
the independent oracle.

## Replay command

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/cache-recency-failed-admission.test.ts
```

## Evidence limits

These are offline, single-isolate unit tests over synthetic byte arrays and
injected executors. They do not exercise a real sandbox runner, trusted digest
derivation, concurrent multi-process durability, clock-based expiry or a
production metrics export service. The full repository CI gate (`pnpm verify`)
is left to GitHub Actions when local memory is constrained to a single test
worker.
