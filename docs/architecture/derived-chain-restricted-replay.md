# Derived context chain restricted replay verification

`packages/db/test/derived-context-chain-readback.pg.test.ts` adds PostgreSQL integration coverage for `createDerivedContextChainReadbackReader` using the real restricted `TenantDatabase` provisioned by `startSnapshotAdmissionFixture()`.

## Scope and boundaries

- Reuses the disposable setup and fixture flags (`DB_TESTS_REQUIRED` or `CTR_FIXTURE_TESTS`) and cleanup from `derived-context-readback.pg.test.ts`.
- Grants only `SELECT, INSERT` on `context_snapshots` and `shared_context_artifacts` to the disposable `snapshot_admission_service` role.
- Adds no production grants, package exports, migrations, or plaintext storage.

## Covered cases

The test admits a commit snapshot, creates a shared context root artifact, and persists three generations (`gen1`, `gen2`, `gen3`) plus a valid sibling branch (`sibling`, parented at `gen1`) through `createDerivedContextLineageWriter`. It then reopens a fresh `createDerivedContextChainReadbackReader` instance and verifies:

- Ordered parent linkage (`rootId`, `gen1.id`, `gen2.id`) across all three generations.
- Matching `tenantId`, `runId`, `headSha`, `repositoryId`, `pullRequestId`, `pullRequestNumber`, and `commitSnapshotId`.
- SHA-256 `contentHash` digests matching both the retained fixture bytes and the writer output.
- Frozen return metadata with no retained payload bytes leaked.

It then verifies that each of the following fails with the single generic error `Derived context chain readback unavailable`, returns no partial metadata, and leaves the `context_snapshots` row count unchanged:

- Substituting `sibling` with its own valid bytes in place of `gen2` or `gen3`.
- Omitting the middle link (`gen2`).
- Reordering generations (`[gen2, gen1, gen3]` and `[gen1, gen3, gen2]`).
- Supplying a different tenant ID.
- Supplying a different run ID sharing the same head SHA.
- Pre-aborted `AbortSignal` and a simulated transaction failure.

## Verification status and open items

- **Offline environment:** Disposable PostgreSQL binaries are not installed in this environment, so `packages/db/test/derived-context-chain-readback.pg.test.ts` skips when run without `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`. CI with PostgreSQL must execute this suite to confirm live database behavior.
- **Open work outside this test:** Turn-execution wiring, replay integration in workers, and durable encrypted storage for derived context bytes remain separate tasks.
