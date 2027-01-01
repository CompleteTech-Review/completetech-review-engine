# Pack storage cache recovery

`packages/evidence/test/pack-storage-cache-recovery.test.ts` exercises recovery of an interrupted evidence upload by pairing `createCachedToolPackExecutor` and `MemoryToolResultStore` with `runToolPackReport` and the real `createEvidenceRuntime` ingestion path over local unit-only storage ports modeled on `runtime.test.ts`.

## Cached execution vs. committed storage

Cached execution and committed storage have distinct responsibilities and guarantees:

- **Cached execution (`MemoryToolResultStore` and `createCachedToolPackExecutor`)** retains raw, root-independent tool output bytes in process memory keyed by tenant, tool ID, exact version, validated configuration digest, and input blob digest. It skips redundant tool execution when those inputs match, does not carry binding identity or expiry, does not persist across process restarts, and never serves as a committed evidence receipt.
- **Committed storage (`createEvidenceRuntime`)** is binding-scoped. Every ingestion reserves a durable `pending` metadata row before uploading an immutable encrypted object (`putIfAbsent`), verifies the envelope contents against the expected normalized plaintext and `toolPack` pins, and transitions the row to `ready` with its `cipherDigest` during `finalize`.

## Scenarios verified

1. **Interrupted finalization after object acceptance:** A pinned root-independent `eslint-json` report (relative path, no `repositoryRoot`) runs through the cached executor and `runToolPackReport`. The cache records a miss and retains the raw bytes under its existing insertion policy. `runtime.ingest` reserves the `pending` row and accepts the encrypted object, then `metadata.finalize` fails before completion. Downloads remain denied while the artifact is `pending`.
2. **Same-binding retry with the same store:** Retrying the original binding hits the cache (skipping tool execution), inspects the already-accepted encrypted object without calling `putIfAbsent` or generating a new key again, verifies the envelope, and finalizes the `pending` row to `ready`. The downloaded normalized payload retains `schemaVersion: 1`, `sourceDigest`, and the original `toolPack` pins.
3. **Fresh run binding:** Repeating with a new `reviewRunId`, `artifactId`, and `snapshotId` under the same tenant, tool, version, configuration digest, and blob digest hits the cache and skips tool execution, but the previous binding's receipt cannot satisfy it. The runtime reserves and finalizes a separate metadata row and encrypted object, denies the old capability URL for the fresh binding, and serves the fresh binding's pins with the same `sourceDigest`.
4. **Conflicting pin on the original identity:** Submitting a different `configurationRef` on the original binding fails with `EvidenceRuntimeError` (`conflict`) without replacing the stored ciphertext, altering the finalized metadata row, or incrementing `putIfAbsent` or key generation counts.

## Offline limits

These tests use synthetic ESLint JSON bytes and unit-only in-memory metadata, object storage, and AES-256-GCM wrapping ports. They do not verify a live sandbox (microVM or gVisor), Postgres, Temporal, KMS, S3, production cache wiring, or trusted digest derivation.
