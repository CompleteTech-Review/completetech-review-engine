# Supply SBOM readback verification

`verifySupplySbomReadback` is an internal helper beside `storeSupplySbom` for offline reconciliation after an ambiguous Syft storage acknowledgment (for example, when object storage commits bytes and then throws `storage_unavailable`, or returns a mismatched acknowledgment). It accepts a trusted original `SupplySbomIdentity`, the expected byte length and SHA-256 digest, and an injected reader scoped to that exact identity.

## Verification contract

Before invoking the reader, the helper validates and freezes a copy of the trusted identity, validates that `expectedByteLength` is an integer within `1..SUPPLY_SBOM_MAX_BYTES` (4 MiB), and validates that `expectedSha256` is a 64-character lowercase hexadecimal digest. It passes the frozen identity and `SUPPLY_SBOM_MAX_BYTES` to the reader.

On a `found` response, the helper:

1. Validates and compares every binding field (`tenantId`, `reviewRunId`, `artifactId`, `headSha`, admitted `snapshotId` and `contentHash`, `tool`, `version`, and `configurationRef`) against the trusted original identity.
2. Checks that the returned bytes are a non-empty `Uint8Array` within `SUPPLY_SBOM_MAX_BYTES` and that metadata fields have valid types and formats.
3. Copies the returned bytes into a bounded owned buffer before checking byte length and recomputing SHA-256, preventing post-read buffer mutation from affecting verification.
4. Returns a frozen `verified` outcome carrying a metadata-only `SupplySbomReceipt` only when every binding, byte length, metadata digest, and recomputed digest match.

Every non-verified outcome returns a frozen `unresolved` result with a fixed reason code: `invalid_request`, `cancelled`, `read_failed`, `not_found`, `invalid_object`, `binding_mismatch`, or `content_mismatch`.

## Safety boundaries

- **Never infers absence from failure.** A thrown or rejected read returns `read_failed`, never `not_found`. Even an explicit `missing` response returns `unresolved` with `not_found`.
- **Never retries writes or fetches externally.** The helper accepts only a read port and performs no storage writes or network requests.
- **Never exposes inventory bytes or raw reader errors.** Both `verified` and `unresolved` results omit byte buffers and reader error messages.

## Caller responsibility to retain the expected digest

Callers are responsible for retaining the trusted original `SupplySbomIdentity`, `expectedByteLength`, and `expectedSha256` computed before or during the original storage attempt so they can pass those exact expectations to `verifySupplySbomReadback` after an ambiguous storage error. In the current `storeSupplySbom` interface, the digest is computed internally and is not attached to `SupplySbomError('storage_unavailable')`; callers that need readback reconciliation must record the expected digest and byte length at their storage boundary (or before handing bytes off to `storeSupplySbom`) rather than trusting metadata returned by a subsequent read.

Callers also remain responsible for authenticating and authorizing the tenant, review run, snapshot, and artifact scope; implementing a reader strictly scoped to that identity with durable tenant-isolated storage; and deciding recovery policy (such as escalating or re-running) when readback returns `unresolved`.
