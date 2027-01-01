# Stored linked requirements across installation authority changes

`apps/worker/test/stored-requirements-authority.test.ts` runs
`apps/worker/test/support/stored-requirements-authority.mjs` in a worker
subprocess against the owned disposable PostgreSQL snapshot admission fixture
(`startSnapshotAdmissionFixture`). It composes `consumeSharedPrContext`,
`openAdmittedCaptureReader` and `createSharedContextArtifactRepository` together
using a test-provisioned restricted database role (`SELECT` on admission and
authority tables, `SELECT, INSERT` on `context_snapshots` and
`shared_context_artifacts`) checked by `assertTenantRole` and forced
row-level security, together with a synthetic AES-256-GCM test envelope.

The test covers three authority transitions:

1. **Suspension while linked requirements are loading.** After
   `openAdmittedCaptureReader` authorizes the admitted capture, the synthetic
   requirements loader pauses on an explicit barrier while the fixture
   administration connection commits `installations.suspended_at`. When the
   loader resumes with a valid complete requirements section, the repository's
   transactional provenance check rejects creation with
   `SharedContextStoreError` before sealing or writing. Persisted row
   inspection confirms zero rows in `context_snapshots` and
   `shared_context_artifacts`, and a follow-up read rejects at
   `openAdmittedCaptureReader` (`not_ready`) without invoking the loader.
2. **Authorized commit and replay across repository reconstruction.** A
   separate authorized run commits a complete linked-requirements section into
   encrypted storage, verifies ciphertext-only persistence and canonical item
   ordering, reconstructs `createSharedContextArtifactRepository`, and verifies
   exact UTF-8 byte equality and SHA-256 digest equality on replay without
   invoking the requirements loader a second time.
3. **Post-commit access revocation and role boundaries.** Suspending the
   installation and removing the `repository_installation_bindings` row each
   cause `openAdmittedCaptureReader` to reject with `not_ready` before
   reopening stored ciphertext or returning cached bytes, while the immutable
   persisted rows remain unchanged. Cross-tenant reads and restricted-role
   mutations against `shared_context_artifacts` and `installations` are also
   rejected.

## Verification command

Run the focused owned PostgreSQL suite locally with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/stored-requirements-authority.test.ts --maxWorkers=1
```

Setting `DB_TESTS_REQUIRED=1` also enables the suite, and `CTR_TEST_PG_BINDIR`
selects the PostgreSQL binary directory when binaries are not on `PATH`. The
test is skipped when neither `CTR_FIXTURE_TESTS` nor `DB_TESTS_REQUIRED` is set.

## Evidence limits

This is local behavioral evidence against a disposable PostgreSQL fixture,
synthetic admitted captures, a synthetic linked-requirements loader, a
test-scoped restricted database role, and an in-memory AES-256-GCM test
envelope. It does not select or wire a production linked-requirements loader or
planner source, verify a KMS deployment or hosted PostgreSQL permissions,
exercise live GitHub installation webhooks or workflow execution, or modify
retention, purge policy, database schema, migrations, or production roles. Full
`#343`, `#789`, and existing human, security, privacy, legal and live gates
remain open.
