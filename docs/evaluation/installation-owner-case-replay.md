# Installation owner case-change replay verification note

This note documents the local fixture coverage in
`packages/db/test/installation-owner-case-replay.test.ts`. It exercises the
restricted PostgreSQL installation control login through
`startInstallationLifecycleFixture` and is not evidence of live GitHub webhook
delivery or production tenant routing.

## Scenario

1. Applies an initial active observation (revision `1`) with two stable numeric
   repository IDs under owner prefix `installation-org`: `301` (`alpha`, active)
   and `302` (`beta`, archived sibling).
2. Applies a scope reduction (revision `2`) that changes the owner prefix only in
   case (`Installation-Org`) while removing `301` and keeping the archived
   sibling `302`. Reads back owner prefixes, active bindings, and
   `installation_lifecycle_receipts` audit rows.
3. Restores `301` under the current owner spelling (`Installation-Org/alpha`)
   at revision `3`.
4. Redelivers the original scope reduction delivery both with its original
   expected revision (`1`) and with the post-restoration revision (`3`). Confirms
   replay returns the historical result (`replayed`, revision `2`) without
   undoing restoration, duplicating audit rows, or creating a second repository
   identity (internal row UUIDs stay identical).
5. Verifies a genuinely different numeric owner (`43`) remains distinct even
   when names compare equal:
   - On the existing binding (`accountId: '42'`), mismatched `ownerId: '43'` is
     rejected client-side (`invalid_input`) and mismatched `accountId: '43'` is
     rejected by PostgreSQL (`unavailable`), with no state or audit mutation.
   - In the fixture's second tenant (`otherTenantId`), provisioning owner `43`
     with equal login `installation-org` and repository full name
     `Installation-Org/alpha` (`github_repo_id: '401'`) stays isolated from
     owner `42` and repository `301`.

## Fixture assumptions

- Storage preserves `repositories.full_name` verbatim (case-sensitive text with
  `UNIQUE (tenant_id, full_name)` and `UNIQUE (tenant_id, github_repo_id)`); no
  lowercasing occurs in `installation_lifecycle_apply`.
- The lifecycle observation contract carries `accountId`, `ownerId`, and
  `fullName` without an organization login field, so `organizations.login`
  remains `installation-org` after repository prefix case changes.
- Because `organizations` enforces `UNIQUE (tenant_id, login)` and
  `repositories` enforces `UNIQUE (tenant_id, full_name)`, two owners with
  case-equal logins and repository names are provisioned across the fixture's
  two tenants to verify distinct numeric owner isolation.
- The test opts in using the repository's existing database fixture gate:
  `DB_TESTS_REQUIRED=1` or `CTR_FIXTURE_TESTS=1`.

## Local command

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run --maxWorkers=1 test/installation-owner-case-replay.test.ts
```

When PostgreSQL binaries are unavailable locally, the fixture suite is skipped
unless `DB_TESTS_REQUIRED=1` or `CTR_FIXTURE_TESTS=1` is set on a host with
PostgreSQL installed (or via `CTR_TEST_PG_BINDIR`).
