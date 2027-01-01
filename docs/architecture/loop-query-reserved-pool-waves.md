# Loop query reserved pool waves

`assessLoopQueryReservedPoolWaves` extends `assessLoopQueryPoolWaves` to account
for explicitly reserved connections that are unavailable to the analyzed
dispatch group. For each matching simultaneous dispatch group across `before`
and `after` snapshots, it reuses the existing grouping, shared pool identities,
and nominal wave lower bounds, then computes usable capacity as
`nominalCapacity - reservedConnections` per pool.

When usable capacity is positive, the module computes finite wave lower bounds
(`ceil(callCount / usableCapacity)`) for each pool and reports the limiting pool
identities, per-site wave bound, and contention waves. When a pool has zero
pending calls, it contributes `0` finite waves even if all connections are
reserved. When a pool has pending calls (`callCount > 0`) and zero usable
capacity, that state is reported separately as `status: 'blocked'` with
`usableWaves: null` and `usableWavesDelta: null` rather than as a finite delay.
A group is flagged with `hiddenRegression: true` when nominal minimum waves did
not increase (`nominalWavesDelta <= 0`) yet usable capacity regressed (either
finite waves increased or the group transitioned from `finite` to `blocked`).

## Input bounds and validation

- Inherits the `loop-query-pool-waves` snapshot bounds: up to 10,000 sites and
  10,000 groups per snapshot, nonnegative safe integer call counts, positive
  safe integer nominal capacities, matching group identities and members across
  revisions, and trimmed non-empty text identities up to 512 characters without
  control characters.
- `reservations` is bounded to 10,000 entries per snapshot. Duplicate pool
  identities, negative or non-safe-integer reserved counts, unknown pool
  identities not present on any site in the snapshot, invalid text identities,
  and reservations exceeding the pool's nominal capacity are rejected with an
  error.
- Missing or `null` reservations for a pool used by a group, unknown call
  counts or pool membership, incomplete snapshots, mismatched groups, or safe
  integer overflow return `status: 'inconclusive'`.
- Output ordering is deterministic across groups, per-pool breakdowns, and
  limiting or blocked pool identity lists.

## Evidence limitations

- Evidence level is always `model_inferred`.
- Estimates are analytical lower bounds derived solely from caller-supplied
  call counts, nominal capacities, reserved counts, and simultaneous dispatch
  groups.
- The module does not predict elapsed time, latency, or throughput; verify pool
  configuration or reservation counts against live systems; inspect or execute
  queries; or make runtime decisions.
- This module remains internal to `@ctr/evidence` with no package export or
  runtime wiring.
