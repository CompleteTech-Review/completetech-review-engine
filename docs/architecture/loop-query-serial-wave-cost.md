# Loop query serial wave cost

`assessLoopQuerySerialWaveCost` compares analytical query dispatch wave lower
bounds across caller-confirmed sequential phase sequences within a loop
iteration. For each revision it calls `assessLoopQueryPoolWaves` with the
revision's snapshot paired with itself, so per-group wave estimates remain
available even when group memberships are split, merged, or renamed between
revisions.

Within each group, parallel sites remain together: independent pools proceed in
parallel and the group's minimum wave count is computed by
`assessLoopQueryPoolWaves`. Across the revision's explicit `phaseOrder`, phase
minima are summed only when both the revision and its underlying snapshot are
complete and `phaseOrder` lists every group exactly once. Each phase reports
its component estimates (`minimumWaves`, `largestPerSiteWaves`,
`contentionWaves`, and `totalCalls`) alongside the revision totals
(`totalMinimumWaves`, `totalCalls`, and `phaseCount`).

A revision sets `minimumWavesIncreased` when `after.totalMinimumWaves` exceeds
`before.totalMinimumWaves`. It sets `serialSplitIncreasedDepth` only when
`minimumWavesIncreased` is true, total query calls are unchanged, and the
after revision splits work across more serial phases.

## Input limits and validation

- Maximum sites, groups, members per group, and `phaseOrder` entries: `10,000`.
- Identity strings (`groupIdentity`, `functionIdentity`, `siteIdentity`, and
  `poolIdentity`): non-empty, trimmed, at most `512` characters, and free of
  ASCII control characters.
- Rejected with an error: malformed input objects, duplicate or unknown
  `phaseOrder` identities, ambiguous site membership appearing in more than one
  group in the same revision, empty group member lists, duplicate sites or
  groups, contradictory pool capacities, and oversized lists.
- Returned as `inconclusive`: incomplete snapshots or phase sequences (including
  a `phaseOrder` that omits a group), unknown call counts or pool memberships,
  or call/wave sums that would exceed `Number.MAX_SAFE_INTEGER`.
- Output phases follow the caller's validated `phaseOrder` deterministically.

## Limits and evidence level

This helper is an internal offline model with evidence capped at
`model_inferred`. It does not infer milliseconds, traffic, pool configuration
correctness, or real execution order, and it makes no runtime claims, adds no
package export, and executes no queries.
