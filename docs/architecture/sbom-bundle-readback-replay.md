# SBOM bundle readback replay

[sbom-bundle-readback-replay.test.ts](../../packages/evidence/test/sbom-bundle-readback-replay.test.ts)
connects `runSupplySnapshotBundle` to `verifySupplySbomReadback` using two
synthetic bundles that emit identical Syft SBOM bytes under distinct review run,
head, snapshot, content hash, artifact, and configuration identities into one
shared in-memory store.

## What the replay verifies

1. **Interleaved completion with a lost acknowledgement after commit.**
   Deferred synthetic ports interleave scanner execution, SARIF ingestion, and
   Syft storage acknowledgements across both bundles. One bundle commits its
   Syft bytes to the shared store and then throws before acknowledging, so
   `runSupplySnapshotBundle` reports `{ status: 'failed', reason: 'storage_unavailable' }`
   while the other bundle completes with a matching `stored` receipt. Private
   error messages and raw SBOM bytes stay out of serialized outcomes.
2. **Independent retained pins and byte verification.**
   Each bundle clones its expected bytes, computes `expectedSha256` and
   `expectedByteLength`, and snapshots its `SupplySbomIdentity` before dispatch.
   Mutating the caller's request objects and original byte buffer after dispatch
   does not affect readback verification. Both objects verify cleanly via
   `verifySupplySbomReadback`, returning frozen metadata-only receipts without
   exposing byte buffers.
3. **Swapped objects fail binding even with matching digests.**
   Swapping the two stored entries under each other's lookup keys leaves
   `sha256` and `byteLength` identical, yet `verifySupplySbomReadback` rejects
   both reads with `{ status: 'unresolved', reason: 'binding_mismatch' }`.
4. **Sibling attribution, explicit failures, and no reruns or rewrites.**
   Healthy scanner siblings remain attributable to each bundle's exact tool,
   version, configuration reference, artifact ID, snapshot ID, and content hash
   even when the sibling SBOM acknowledgement is lost or another scanner returns
   an invalid report. Uncommitted storage failures return `not_found` on
   readback, transient read outages return `read_failed` (never inferring
   absence), tampered equal-length bytes return `content_mismatch`, and no
   readback step invokes scanner execution, SARIF ingestion, SBOM execution, or
   storage writes again.

## Scope and limits

All ports and the shared store are synthetic and in-memory. This test does not
exercise scanner activation, egress proxy policy, live object storage, durable
recovery workflows, tenant isolation enforcement, or authorization checks.
Integration owners must supply and validate those controls when connecting
`runSupplySnapshotBundle` and `verifySupplySbomReadback` to production review
orchestration.
