# Sandbox disposal and bounded report cache

`packages/evidence/test/sandbox-cache-disposal.test.ts` connects
`runToolPackReport`, `createCachedToolPackExecutor`, and
`createOfflineToolPackExecutor` with `MemoryToolResultStore`, an owned in-memory
`SandboxPackBackend`, and `createEvidenceRuntime` backed by in-memory metadata,
object, and key doubles.

It reuses the existing pack declaration in `schemas/examples/tool-pack.v1.json`
(`example-tests`, version `0.4.0`, `junit` normalizer) and the local fixture
`fixtures/evidence/junit-mixed.xml`. No external tools are executed.

## Covered scenarios

- **Disposal barrier before cache and ingestion:** `session.run` resolves with
  valid report bytes while `session.dispose` is held open. Before disposal
  completes, the run stays pending, the cache holds zero bytes, and neither
  ingestion nor evidence reservation runs. Once disposal succeeds, the bytes are
  cached and ingested with the invocation's receipt.
- **Disposal rejection and retry:** Rejecting `session.dispose` after a valid
  report produces `ToolPackRunnerError` with reason `execution_failed`, leaves
  the cache empty, and skips ingestion. Retrying with the same digests acquires
  a fresh sandbox session, succeeds, caches the report, and ingests it.
- **Cancellation during disposal wait and retry:** Aborting the caller signal
  while `session.dispose` is pending does not release the caller early; cleanup
  still finishes before `runToolPackReport` rejects with reason `cancelled`. No
  bytes enter the cache or ingestion, and a retry with the same digests acquires
  a fresh session.
- **Warm cache replay with new changed lines:** After a successful cold miss, a
  second invocation with a new artifact ID and different `changedFiles` hits the
  warm cache without acquiring another sandbox session. Both artifacts are
  ingested with distinct bindings and receipts, and the replayed artifact is
  normalized against the new changed lines (`failingOnChangedLines` changes from
  `0` to `1`).
- **Root-dependent exclusion:** A report carrying `repositoryRoot` still waits
  for disposal and is ingested with that `repositoryRoot` option, but it is not
  inserted into the shared cache. A follow-up invocation with the same digests
  misses the cache and acquires a fresh sandbox session.

## Offline limits

- The suite uses an owned in-memory sandbox backend and in-memory evidence
  runtime doubles. It does not start a microVM or gVisor runtime, execute real
  tools, or talk to Postgres, S3, or Temporal.
- `MemoryToolResultStore` enforces its byte budget only on retained output bytes
  within a single process; map entries, keys, caller copies, and executor
  allocations are outside that bound.
- Trusted digest derivation, tenant authorization, real tool determinism,
  sandbox isolation acceptance, cache durability, and production capacity remain
  open owner decisions.
