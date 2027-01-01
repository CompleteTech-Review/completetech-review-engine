# TestPilot sharded coverage head source

`apps/worker/src/testpilot-sharded-head.ts` connects
`composeTestpilotReportShards` (now exported from `@ctr/evidence`) to the
coverage source consumed by `assembleTestpilotHeadEvidence` and
`assembleCurrentTestpilotHeadEvidence`.

## Source contract

`TestpilotSources.coverage` accepts either:

- **Unsharded source** (existing behavior):
  `{ binding, reports }` — normalized through `buildTestpilotLineMap`.
- **Sharded source**:
  `{ binding, expected, shards }` — composed through
  `composeTestpilotReportShards` against the caller-supplied trusted `expected`
  shard inventory.

`createTestpilotShardedCoverageSource(binding, expected, readShards)` snapshots
`binding` and `expected` once at creation time so later caller mutations or
delivery payloads cannot alter the expected inventory. Only the shard delivery
array is fetched asynchronously when `coverage()` runs.

An ambiguous source object that supplies `reports` alongside `expected` or
`shards`, or omits either `expected` or `shards`, is rejected as
`{ status: 'unavailable', reason: 'invalid_data' }`.

## Composition and failure handling

- Complete shard sets are projected onto changed lines using the shared
  `projectTestpilotCoverageFiles` helper, matching the unsharded output for
  overlapping per-test identities, zero-hit (`unknown`) lines, and
  `not_instrumented` ranges.
- Duplicate deliveries for the same `(testId, shardId)` are deduplicated when
  metadata, provenance, and raw bytes match identically. Conflicting duplicates,
  unexpected shards, or `executionId` mismatches return
  `{ status: 'unavailable', reason: 'invalid_data' }`.
- Incomplete shard sets (`complete: false`, such as a missing expected shard)
  return `{ status: 'unavailable', reason: 'invalid_data' }`.
- Binding mismatches return `{ status: 'unavailable', reason: 'binding_mismatch' }`.
- Failing shard readers return `{ status: 'unavailable', reason: 'source_unavailable' }`.
- Check-run observations remain independently validated and preserved whenever
  coverage is unavailable.
- All outputs keep `evidenceLevel: 'model_inferred'`.

## Current-head wrapper and scope

`assembleCurrentTestpilotHeadEvidence` inherits sharded coverage support
through `assembleTestpilotHeadEvidence`. A push observed between the initial and
final head reads withholds the combined result without leaking stale check or
coverage details.

This integration is offline-only. It does not perform live GitHub reads,
sandbox execution, or token handling.
