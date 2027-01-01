# Transfer after repository scope removal and late replay

This note documents the offline lifecycle coverage added in
`packages/installations/test/transfer-after-scope-removal.test.ts` for
repository scope removal (`installation_repositories` `removed`), subsequent
transfer of the same numeric GitHub repository ID to an independent destination
installation (`installation_repositories` `added`), and later redelivery of the
original signed source scope removal event.

It builds on the bounded signed reconciliation contract in
[`installation-lifecycle.md`](installation-lifecycle.md) and
[`repository-transfer-replay.md`](repository-transfer-replay.md) without
changing migrations, production runtime code, or fixture gating.

## Seeded topology and replay inputs

Two independent tenants, organizations, Review App installations, restricted
installation-control logins, and RLS-enforced tenant session logins are seeded:

| Role        | Tenant slug      | Org ID / login            | Installation ID | App namespace / ID | Control login          | Tenant session login         |
| ----------- | ---------------- | ------------------------- | --------------- | ------------------ | ---------------------- | ---------------------------- |
| Source      | `installation-a` | `42` / `installation-org` | `101`           | `review` / `201`   | `installation_control` | `source_tenant_session`      |
| Destination | `installation-b` | `84` / `destination-org`  | `102`           | `review` / `201`   | `destination_control`  | `destination_tenant_session` |

Three repositories are exercised, including an unrelated repository with a
similar name (`service-core-ops`) in both tenants so scope updates and readbacks
prove matching by exact tenant-scoped numeric `github_repo_id` rather than name
prefix:

| Numeric repo ID | Initial owner / full name                  | Post-transfer owner / full name       | Role in scenario                           |
| --------------- | ------------------------------------------ | ------------------------------------- | ------------------------------------------ |
| `301`           | `42` / `installation-org/service-core`     | `84` / `destination-org/service-core` | Removed from source, then added to dest    |
| `302`           | `42` / `installation-org/service-core-ops` | unchanged                             | Unrelated similarly-named source repo      |
| `303`           | `84` / `destination-org/service-core-ops`  | unchanged                             | Unrelated similarly-named destination repo |

Each delivery is a raw JSON payload signed with HMAC-SHA256 using the shared
App webhook secret and paired with exact lowercase headers (`x-github-event`,
`x-github-delivery`, `x-hub-signature-256`):

1. **Source seed (`installation`, `action: "created"`):** Authoritative
   inventory for installation `101` returns `[301, 302]`.
2. **Destination seed (`installation`, `action: "created"`):** Authoritative
   inventory for installation `102` returns `[303]`.
3. **Source scope removal (`installation_repositories`, `action: "removed"`,
   `sourceRemovalDeliveryId`):** Signed with `repositories_removed: [{ id: 301 }]`
   while synthetic authoritative inventory for installation `101` returns `[302]`.
   The exact raw body and headers are retained unchanged for later redelivery.
4. **Destination transfer addition (`installation_repositories`, `action: "added"`,
   `destAddDeliveryId`):** Signed with `repositories_added: [{ id: 301 }]` while
   synthetic authoritative inventory for installation `102` returns
   `[301 (destination-org/service-core), 303 (destination-org/service-core-ops)]`.
5. **Late redelivery of `sourceRemovalDeliveryId`:** Replays the exact original
   signed source removal delivery against the source operator while source
   inventory remains `[302]`.
6. **Negative boundary checks:**
   - Sending the signed `sourceRemovalDeliveryId` to the destination operator is
     refused before GitHub acquisition because the signed installation/account
     IDs do not match the destination control binding.
   - Reusing `sourceRemovalDeliveryId` on the source operator when authoritative
     inventory differs from the stored receipt observation fails closed as a
     receipt conflict with zero mutation.
7. **Interrupted inventory read repeat:** Repeats the full sequence from a fresh
   seed, injecting HTTP `503` failures on `/installation/repositories?` for the
   source installation before removal commits—first on enumeration pass 1, then
   on consistency-check pass 2—before retrying the same `sourceRemovalDeliveryId`
   to completion and continuing through transfer addition and late replay.

## Expected observations after each commit

Both tenants are read back after every commit (and after every interrupted or
refused attempt) through their own RLS-enforced sessions (`openTenantDatabase`
with separate source and destination logins in the PostgreSQL suite, and
isolated per-tenant session views in the offline loopback protocol suite):

| Step                                  | Operator result                                  | Source tenant session observation                                                                                                                               | Destination tenant session observation                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After seed                            | Source `applied` rev `1`; Dest `applied` rev `1` | Bound `[301, 302]`; receipts `1` (`[301, 302]`); both `301` and `302` active under org `42`                                                                     | Bound `[303]`; receipts `1` (`[303]`); `303` active under org `84`                                                                                                                      |
| After interrupted read (503 pass 1/2) | `unavailable` (exit `1`)                         | Unchanged: rev `1`, receipts `1`, bound `[301, 302]` (no partial removal or receipt written)                                                                    | Unchanged: rev `1`, receipts `1`, bound `[303]`                                                                                                                                         |
| After source removal commit           | Source `applied` rev `2`, `active`               | Bound `[302]`; historical row `301` retained (`archived = false`, unbound); receipts `2` (`1:[301,302]`, `2:[302]`); `301` admission denied (`missing_binding`) | Unchanged: rev `1`, receipts `1`, bound `[303]`                                                                                                                                         |
| After destination addition commit     | Dest `applied` rev `2`, `active`                 | Unchanged: rev `2`, receipts `2`, bound `[302]`; `301` admission still denied (including cross-tenant UUID denial)                                              | Bound `[301, 303]`; `301` has destination tenant/org/installation IDs, distinct UUID, `destination-org/service-core`; receipts `2` (`1:[303]`, `2:[301,303]`); `301` admission succeeds |
| After old removal redelivery          | Source `replayed` rev `2`, `active`              | Unchanged: rev `2`, receipts `2` (identical SHA-256 digests, no duplicate audit row), bound `[302]`; `301` admission still denied; `302` admission succeeds     | Unchanged: rev `2`, receipts `2`, bound `[301, 303]` (`301` not evicted, `303` intact); `301` and `303` admissions succeed                                                              |
| After cross-tenant / conflict replay  | `unavailable` (exit `1`)                         | Unchanged: rev `2`, receipts `2`, bound `[302]`                                                                                                                 | Unchanged: rev `2`, receipts `2`, bound `[301, 303]`                                                                                                                                    |

In the disposable PostgreSQL suite, admin inspection additionally verifies that
`webhook_installation_routes` keeps one active route for source installation
`101` and one active route for destination installation `102` across all steps.

## Fixture gating and local commands

The test file preserves existing fixture gating and migration history:

- **Focused offline protocol suite (always runs):** Exercises the real
  `reconcileSignedInstallationWebhook` and `@ctr/github-app`
  `captureConfiguredInstallationLifecycle` against a loopback GitHub HTTP server
  and an in-memory dual-tenant control/session model:

  ```sh
  pnpm --filter @ctr/installations exec vitest run test/transfer-after-scope-removal.test.ts --maxWorkers=1
  ```

- **Disposable PostgreSQL + CLI service-roundtrip suite (gated):** Skipped by
  default when PostgreSQL fixture flags are unset. Enabled when
  `CTR_INSTALLATION_INTEGRATION=1`, `CTR_FIXTURE_TESTS=1`, or
  `DB_TESTS_REQUIRED=1` is set (with `CTR_TEST_PG_BINDIR` if PostgreSQL 16
  binaries are not on `PATH`):

  ```sh
  CTR_INSTALLATION_INTEGRATION=1 pnpm --filter @ctr/installations exec vitest run test/transfer-after-scope-removal.test.ts --maxWorkers=1
  ```

## Limits of the offline proof

- The ungated loopback protocol tests do not run PostgreSQL, SQL migration
  `0034`, or PostgreSQL Row-Level Security policies; they prove signed webhook
  verification, `@ctr/github-app` JWT/token minting, double-enumeration
  consistency checks, HTTP `503` interruption fail-closed behavior, and
  caller-side replay/isolation orchestration against an in-memory dual-tenant
  store.
- The gated disposable PostgreSQL suite requires local or CI PostgreSQL 16
  binaries and is skipped in environments without them. Even when executed, it
  uses synthetic loopback GitHub responses and administrator-seeded control
  grants rather than live GitHub webhooks, real repository transfers, or
  production credentials.
- Neither suite proves automatic webhook delivery, durable retry queues,
  unknown-installation bootstrap provisioning, `installation_target` rename
  handling, immediate cross-service enforcement, or cancellation/suppression of
  already-running reviews. Full acceptance criteria for `#281`, `#282`, and
  `#283` remain open for service owners and live deployment verification.
