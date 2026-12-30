# SupplyShield cache replay and report delivery

`packages/evidence/test/supply-cache-replay.test.ts` composes the real
`runSupplyPackReports` path with `createCachedToolPackExecutor`, a shared
`MemoryToolResultStore`, SARIF normalization, and `deliverToolCacheReport` for
`osv-scanner` and `trivy-filesystem`. It uses only synthetic SARIF bytes and
fake execution, ingestion, and sink ports.

The scenario starts cold, then replays identical report bytes under a different
changed-line selection. Both tools hit the cache, while ingestion runs again
and marks the finding against the current changed line. Changing only the
`osv-scanner` configuration digest causes only that tool to execute again. A
budget of exactly two report outputs and a subsequent blob change force
least-recently-used eviction; per-tool hit, miss, and eviction counters are
checked against the individual execution sequence.

The test captures a delivery report while a later supply run updates the cache,
then rejects the sink. The captured immutable report remains stable, the supply
run still succeeds, and the returned per-tool counters agree with the store's
observed lookups and evictions.

## Offline limits

This is an in-memory replay with synthetic reports and fake ports. It does not
run scanners, contact GitHub, persist evidence, or connect a telemetry backend.
It verifies cache-key behavior and report delivery contracts for this scenario;
it does not establish production digest authority, real scanner determinism,
durable cache behavior, or live monitoring delivery.
