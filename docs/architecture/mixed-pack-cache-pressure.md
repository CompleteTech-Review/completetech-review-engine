# Mixed-pack cache pressure replay

`mixed-pack-cache-pressure.test.ts` runs the PipelineGuard `actionlint` fixture
and SupplyShield `osv-scanner` fixture through their existing configuration
selectors, the shared `MemoryToolResultStore`, and the cached tool-pack executor.
The injected executor returns the same synthetic, root-independent bytes for
each pinned invocation; a counting call log shows which tool executions were
actually needed. The recording ingestion port runs for every report, including
cache hits.

The output-byte budget holds exactly two synthetic reports. The test inserts one
report from each pack, hits PipelineGuard to refresh its LRU position, then runs
PipelineGuard on a second blob. That insertion evicts SupplyShield's older
report. Replaying PipelineGuard hits its retained report; replaying SupplyShield
executes its pinned invocation again. The exact invocation list, ingestion
count, per-tool cache report, and store byte count are checked against those
observations. Further SupplyShield runs use the same blob with a different
configuration digest and then a different tenant, proving both identities miss.

## Fixture assumptions and limits

- Configuration references map to fixture-owned SHA-256 digests, and admitted
  blob hashes and tenant IDs are supplied directly by this test. Production
  callers still need trusted authorization and digest derivation.
- The executor bytes and ingestion port are synthetic. No scanner, sandbox,
  durable store, telemetry exporter, GitHub service, or live integration runs.
- The store budget counts retained output bytes only. Entry/key overhead,
  counters, executor allocations, and total process memory are outside it.
- The test demonstrates the existing in-memory LRU and report projection across
  two pack configuration paths; it does not establish production runner wiring,
  tool determinism, persistence, or exported metrics.
