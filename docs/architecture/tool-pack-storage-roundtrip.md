# Tool-pack storage roundtrip

`packages/evidence/test/runtime.test.ts` exercises `runThreatPack` through the real `createEvidenceRuntime` ingestion path and the local unit-only storage harness (`harness()`). Earlier pack tests replaced `ingest` with a direct normalizer call, which skipped pin validation, encrypted envelope storage, immutable replay checks, and conflict handling.

## Scope covered

- **Fork identity and platform configuration:** `runThreatPack` receives distinct `baseRepositoryId` and `headRepositoryId` values alongside both repository and platform configuration references. Configuration selection chooses the `platform` source and reference for both Semgrep and Gitleaks.
- **Separate artifact bindings and stored pins:** Inert executor output supplies synthetic SARIF reports for Semgrep and Gitleaks under distinct artifact IDs. Downloading each encrypted object verifies that plaintext findings are absent from stored ciphertext and that each normalized artifact retains `schemaVersion: 1`, `sourceDigest`, its own tool name and exact version, the `toolPack` snapshot and platform configuration pins matching its receipt, and `static_tool` evidence attribution (`tier: 0`, `source: 'static_tool'`, `evidenceLevel: 'static_tool'`).
- **Immutable replay:** Re-running `runThreatPack` with identical inputs returns `complete` with the same metadata and keeps the original encrypted bytes, key generation count, and `putIfAbsent` count unchanged.
- **Pin conflict without replacement:** Changing a pin under the same artifact identity (a Semgrep version change through `runThreatPack`, and a `configurationRef` change directly on `runtime.ingest`) fails with `ingestion_failed` / `conflict` without replacing the stored ciphertext or overwriting its pins. The unchanged Gitleaks sibling still replays its immutable artifact.
- **Malformed sibling report:** Returning malformed SARIF for Semgrep alongside valid synthetic SARIF for Gitleaks produces `status: 'partial'`. The malformed report leaves no metadata row or stored object and its binding cannot be downloaded. The valid Gitleaks artifact is stored and retains its pins and `static_tool` attribution.

## Out of scope

These tests use inert synthetic SARIF inputs and unit-only in-memory storage and AES wrapping ports. They do not run real Semgrep or Gitleaks scanners, introduce or verify a sandbox (microVM or gVisor), contact Postgres, Temporal, KMS, or S3 services, or choose production tool versions or configuration registries.
