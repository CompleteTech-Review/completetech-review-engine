# Signed head admission matrix

`apps/api/test/support/upload-admission-owned.mjs` (invoked by
`apps/api/test/evidence-upload.pg.test.ts` when `DB_TESTS_REQUIRED` or
`CTR_FIXTURE_TESTS` is set) exercises `POST /evidence/uploads` against two
independent admission stores backed by one isolated PostgreSQL instance and
`evidence_upload_consume`.

## Fixture setup

The fixture provisions one repository and pull request under the primary tenant
with two distinct `commit_snapshots`, two distinct `review_runs`, and two
enabled `evidence_upload_approvals` rows that share the same tenant,
installation, repository, workflow ref, workflow SHA, GitHub run ID (`123`),
GitHub run attempt (`1`), tool name and tool version, differing only in
`review_run_id` and `head_sha`:

- Run 1 (`run`) bound to `head` (`'a'.repeat(40)`).
- Run 2 (`secondRun`) bound to `secondHead` (`'d'.repeat(40)`).

A second tenant (`foreign`) is also seeded with a distinct repository and
enabled admission role mapping so cross-tenant requests can be verified.

## Admission matrix

| Case                      | Signed token                     | Requested run | State                                            | Expected          | Side effects                                                                                                                                                                                           |
| ------------------------- | -------------------------------- | ------------- | ------------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Valid first run           | `head`, primary repo             | `run`         | active, both approvals enabled                   | `201`             | 1 metadata row, 1 encrypted object, 1 receipt keyed by `(tenant_id, token_digest)` with `installation_id` and `admitted_at`; run and head are recorded only in the metadata row                        |
| Token replay              | same JWT as first run            | `run`         | active, second admission store                   | `403`             | none                                                                                                                                                                                                   |
| Unknown head SHA          | `'c'.repeat(40)`, primary repo   | `run`         | active                                           | `403`             | none                                                                                                                                                                                                   |
| Wrong repository          | `head`, `other/repo`             | `run`         | active                                           | `403`             | none                                                                                                                                                                                                   |
| Invalid JWT               | malformed token string           | `run`         | active                                           | `401`             | none                                                                                                                                                                                                   |
| Foreign tenant repository | `head`, foreign repo/IDs         | `run`         | active                                           | `403`             | none                                                                                                                                                                                                   |
| Crossed SHA -> run 1      | `secondHead`, primary repo       | `run`         | active, both approvals enabled                   | `403`             | none                                                                                                                                                                                                   |
| Crossed SHA -> run 2      | `head`, primary repo             | `secondRun`   | active, both approvals enabled                   | `403`             | none                                                                                                                                                                                                   |
| Valid second run          | `secondHead`, primary repo       | `secondRun`   | active, both approvals enabled                   | `201`             | 2nd metadata row, 2nd encrypted object, 2nd receipt keyed by `(tenant_id, token_digest)` with `installation_id` and `admitted_at`; run and head are recorded only in the metadata row; run 1 unchanged |
| Revoked earlier approval  | fresh `head`, primary repo       | `run`         | `run` approval `enabled=false`                   | `403`             | none                                                                                                                                                                                                   |
| Suspended installation    | fresh `secondHead`, primary repo | `secondRun`   | `installation_lifecycle_state.state='suspended'` | `403`             | none                                                                                                                                                                                                   |
| Shared installation quota | 60 fresh `secondHead` JWTs       | `secondRun`   | reactivated (`state='active'`)                   | 58 `201`, 2 `429` | total 60 metadata rows, 60 encrypted objects, 60 receipts                                                                                                                                              |

## What this proves at admission

1. **Exact run-to-head binding.** Even when two approved review runs exist for
   the same repository, pull request, workflow ref, workflow SHA, run ID and
   run attempt, crossing the signed SHA with the other run's ID is rejected with
   `403` in both directions.
2. **Scoped persistence.** Correctly paired requests persist evidence metadata
   and encrypted objects only under the matching `(tenantId, reviewRunId,
headSha)` tuple.
3. **Revocation and suspension enforcement.** Disabling an earlier run's
   approval or suspending the installation lifecycle state rejects fresh,
   otherwise matching signed requests with `403`.
4. **No side effects on rejection.** Every rejected request leaves the metadata
   map, encrypted object map and `evidence_upload_receipts` count unchanged.
5. **Preserved replay and quota behavior.** Cross-store token replay remains
   rejected with `403`, and the shared per-installation quota of 60 admissions
   per minute counts both earlier accepted runs together.

## What this does not change or prove

- Enrollment, OIDC verification policy and supported upload formats are
  unchanged.
- This test proves transactional checks inside `evidence_upload_consume` at
  admission time only. It does **not** close the later race between admission
  and object storage finalization, nor does it establish current-head authority
  or revocation enforcement through the storage step.
- Deployed integration tests with real GitHub OIDC tokens, S3/object storage
  and Temporal remain separate verification work.
