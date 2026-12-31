# Derived context chain readback

The internal derived context chain readback reader verifies an ordered sequence of derived context snapshots back to an independently supplied root before callers rely on replay lineage. It delegates each child check to `createDerivedContextReadbackReader` over the same `TenantDatabase` boundary and returns only frozen identity and SHA-256 digest metadata. It is not exported as a public package API and performs no schema, retention, plaintext storage, or worker changes.

## Caller authorization and root trust

This reader follows [ADR 0010](../adr/0010-enforced-tenant-database-sessions.md). It accepts only a `TenantDatabase` facade, never imports a database driver, and executes no writes; every child read runs inside a tenant-scoped transaction enforced by forced row-level security.

Authentication, role authorization, and tenant selection remain the caller's responsibility before calling the reader. The caller also supplies the expected `rootId` and retains the encoded bytes for each derived snapshot in durable encrypted storage. Because this reader does not establish or verify the root snapshot's bytes, `rootId` must come from an independently trusted source for the authorized tenant, run, and head commit.

## Verification bounds and input custody

The chain must be a non-empty array of at most 64 derived nodes ordered from the direct child of `rootId` through the final descendant. Before any asynchronous work, the reader reads all request fields once, rejects malformed identifiers, empty or over 4 MiB buffers, duplicate snapshot IDs, and reuse of `rootId`, and copies each node's `encodedBytes` into an independent `Uint8Array` so later caller mutations cannot affect verification.

For each node in order, the reader propagates the caller's `AbortSignal`, calls `createDerivedContextReadbackReader` with the previous node's ID (or `rootId` for the first node) as `expectedParentId`, and re-checks returned fields in code. It requires identical `tenantId`, `runId`, `headSha`, `repositoryId`, `pullRequestId`, `pullRequestNumber`, and `commitSnapshotId` across the entire chain, plus an exact ordered parent linkage and valid SHA-256 hex digest for every entry.

## Failure behavior

Any invalid input, repeated ID, missing row, mismatched parent, substituted sibling, swapped or altered bytes, cross-link identity mismatch, aborted signal, or database failure throws the single generic error `Derived context chain readback unavailable`. No partial chain, snapshot identifiers, digests, or encoded bytes are returned or included in the error message.

## Verification scope

Unit tests in `packages/db/test/derived-context-chain-readback.test.ts` cover two-generation verification, mid-chain sibling substitution, swapped bytes, repeated IDs, wrong root, pre-aborted and mid-chain cancellation, input copying under mutation, identity consistency across generations, bounds checks, and database errors using a local `TenantDatabase` double. Live PostgreSQL integration and worker replay wiring remain with the runtime owner.
