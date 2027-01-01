# Loop query pool saturation margin

`assessLoopQueryPoolSaturationMargin` extends the offline pool wave model from
[`loop-query-pool-waves`](../../packages/evidence/src/loop-query-pool-waves.ts)
with a sensitivity calculation for a caller-declared increment in simultaneous
work (`additionalCalls`).

For each known pool in a caller-confirmed simultaneous dispatch group, it
computes:

- `poolHeadroom`: additional calls the pool can absorb without increasing its
  own minimum wave count (computed from the remainder so exact multiples and
  empty pools have headroom `0`).
- `groupHeadroom`: additional calls the pool can absorb without increasing the
  group's minimum wave count, including waves hidden by slower sibling pools.
- `groupWaveTrigger`: the smallest positive call increase to that pool that
  causes another group wave (`groupHeadroom + 1`).
- `isBottleneck`: whether the pool ties for the group's minimum wave count.
- Sensitivity projection for `additionalCalls` applied to each pool
  individually while siblings stay fixed: `projectedCallCount`,
  `projectedPoolWaves`, `projectedGroupWaves`, `localWavesIncreased`,
  `groupWavesIncreased`, and `localWaveHiddenBySibling`.

## Input limits and invariants

Conventions match `loop-query-pool-waves`:

- At most 10,000 sites, 10,000 groups, and 10,000 sites per group.
- Identifiers must be non-empty, trimmed text up to 512 characters with no
  control characters.
- Call counts and `additionalCalls` must be nonnegative safe integers; pool
  capacities must be positive safe integers.
- Conflicting capacities for the same pool within a snapshot throw.
- Incomplete snapshots, changed group membership across revisions, unknown call
  counts or pool capacities (`null`), or any safe-integer arithmetic overflow
  (sum, sibling slack, trigger, or projected count) return `inconclusive`.
- Output ordering is deterministic by group identity and pool identity.

## Limitations

Every result carries `evidenceLevel: 'model_inferred'`. The analysis produces
analytical lower bounds and sensitivity margins from caller-supplied inputs
only. It does not observe runtime latency, throughput, queue depth, or actual
pool configuration, and it does not execute queries, register tools, or alter
public package exports.

## Rollback

This is a self-contained internal module with no runtime wiring or public
exports. Rolling it back requires only removing
`packages/evidence/src/loop-query-pool-saturation-margin.ts`, its test file,
this note, and its changeset.
