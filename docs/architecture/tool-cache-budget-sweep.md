# Tool cache byte-budget sweep

`packages/evidence/test/tool-cache-budget-sweep.test.ts` checks that
`MemoryToolResultStore` and `createToolCacheIntervalSampler` agree with an
independent LRU reference model across several byte budgets using the same
deterministic workload.

## Reference model

`SequenceReferenceCache` tracks entries by monotonic last-access sequence
numbers instead of `Map` insertion order. Every cache hit and every accepted
write increments the sequence counter and updates that entry's `lastAccess`
value. On eviction, the reference model scans for the strictly smallest
`lastAccess` value, removes that entry, decrements retained bytes, and credits
the eviction to the victim's `toolId`.

## Workload and capacities

The same seven-phase workload is replayed on fresh stores at capacities `0`,
`4`, `6`, `8`, `10`, `12`, and `24` bytes, and again across a separate sequence
of capacity changes (`12`, `6`, `8`, `0`, `24`):

1. **Seed and initial misses:** Initial miss on `alpha`, followed by writes for
   `alpha` (1 B), `beta` (2 B), `gamma` (3 B), and `delta` (2 B).
2. **Refresh small entry:** Reads the small `alpha` entry to advance its
   recency, misses on a new `alpha` key, and reads `beta`.
3. **Variable-size replacements:** Replaces `beta` with a larger payload (3 B)
   and then a smaller payload (1 B), verifying both reads.
4. **Oversized refused replacements:** Attempts to replace `beta` with a 25 B
   payload (exceeding every capacity in the sweep) and `gamma` with an empty
   0 B payload, then verifies survivors and counters are untouched.
5. **Multi-victim eviction:** Writes a 7 B `alpha` entry that can evict several
   older entries across different tools in one write while preserving the
   recently accessed small entry when budget allows.
6. **Idle phase:** Performs no operations and checks that all interval deltas
   are zero, hit rates are `null`, and retained bytes stay unchanged.
7. **Secondary burst and drain:** Writes a 4 B `beta` entry and reads every key
   in the pool to confirm the surviving entries and final counters.

## Assertions

After each phase, the test compares:

- Actual read bytes (mutating returned copies after checking) and write
  booleans.
- Retained bytes against both the reference model and `byteBudget`.
- `createToolCacheIntervalSampler.sample()` deltas for hits, misses,
  victim-attributed evictions, and `hitRate` (`null` when `hits + misses === 0`).
- Cumulative `store.metrics(toolId)` values for every tool in the fixed
  trusted catalog, including an idle tool that stays at zero counters and a
  `null` hit rate.
- Sampling non-interference by comparing an observed store (with extra idle
  `sample()` calls between operations) against an unobserved control store.

## Limits and non-assumptions

- Production code is unchanged.
- The test makes no assumption that hit rates increase monotonically with
  capacity, uses no real clocks or timers, and connects to no external metrics
  collector, runner loop, or durable storage backend.
