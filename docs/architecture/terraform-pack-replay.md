# Terraform (TFLint) tool-pack offline replay

`packages/evidence/src/terraform-pack-replay.ts` provides an internal offline
composition (`replayTerraformPack`) that connects the existing
`runToolPackReport` runner to `projectTerraformLintEvidence` for a single
version-pinned TFLint SARIF invocation.

## Behavior

1. Validates upfront that the caller supplied valid ports, an unaborted signal,
   a schema v1 pack declaring `tflint` with normalizer `sarif` and matching
   pinned version, and a bounded Terraform inventory (`.tf` or `.tf.json` paths,
   no duplicates, at most 5,000 files and 200,000 ranges, valid positive line
   ranges).
2. Snapshots the inventory and derives `changedFiles` from that exact snapshot
   so the runner and the projector always inspect the same changed Terraform
   inventory.
3. Wraps `ports.ingest` to capture a defensive copy of the SARIF bytes and
   frozen `provenance` from the actual ingestion payload constructed by
   `runToolPackReport`.
4. Forwards the payload to `ports.ingest` and waits for `runToolPackReport` to
   resolve successfully before projecting observations.
5. Calls `projectTerraformLintEvidence` with the captured bytes, trusted
   provenance, and snapshotted inventory, returning deterministic observations
   with an evidence ceiling of `static_tool`.

If execution fails, ingestion fails, the signal is aborted before or after
ingestion, or `projectTerraformLintEvidence` rejects the SARIF report (including
mismatched or missing tool identity metadata), no observations are released.

## Input assumptions and limits

- **Internal and offline only:** this module is not re-exported from package
  entrypoints, does not register tool packs, and does not execute TFLint or any
  sandbox.
- **Trusted caller inputs:** the caller supplies the admitted snapshot, artifact
  binding, version-pinned pack declaration, opaque configuration reference,
  changed Terraform inventory, and injected executor/ingestion ports.
- **Identity cannot come from report metadata:** SARIF driver name and version
  must match the trusted Tier 0 `tflint` provenance supplied by the runner
  boundary; report metadata cannot override or establish identity.
- **No production integration claims:** unit tests use synthetic SARIF bytes and
  in-memory ports. Production pack registration, sandbox execution, durable
  storage, admission authority, and CI runs are not exercised here and remain
  open for the evidence and InfraSentry owners.
