# Repository name cycle admission

The owned PostgreSQL test `packages/db/test/repository-name-cycle-admission.test.ts`
uses the existing installation lifecycle fixture to verify a single installation
observation that rotates three occupied repository names among three existing
numeric GitHub repository IDs (`301`, `302`, `303`: `alpha -> beta -> gamma ->
alpha`).

## What the test checks

1. Seeds all three repositories at revision `1` and admits distinct immutable
   captures for the same pull request number (`7`) and head SHA under each
   numeric identity.
2. Applies the three-way name rotation in one `installation_lifecycle_apply`
   call at revision `2`, relying on the existing retirement step in migration
   `0034_installation_lifecycle.sql` to vacate all occupied names before
   assigning the rotated names.
3. Reads back repository UUIDs, `repository_installation_bindings` rows and
   historical `commit_snapshots` bytes (`capture_document`,
   `capture_content_hash`, `diff`, `capture_installation_id`,
   `capture_github_app_id`), confirming internal UUIDs, bindings and historical
   capture bytes remain unchanged.
4. Admits a fresh head using the rotated names and asserts that the acquisition
   callback receives the expected numeric `repositoryId` and `owner`/`repo`
   binding each time.
5. Attempts admissions with stale name and numeric ID pairings (old name with
   current ID, current name with old ID) and asserts `SnapshotAdmissionError`
   (`invalid_input`) with no changes to `repositories`,
   `repository_installation_bindings`, `pull_requests`, `commit_snapshots` or
   `review_runs`.
6. Applies a subsequent rename at revision `3` (`301` renamed from `beta` to
   `beta-renamed`), replays the revision-`2` rotation delivery and verifies it
   returns the original receipt (`status: 'replayed'`, `revision: '2'`,
   `state: 'active'`) while leaving the revision-`3` binding, rows and receipt
   count intact.
7. Reuses the rotation delivery ID with a conflicting observation and verifies
   it fails closed (`InstallationControlDatabaseError`, `unavailable`) without
   changing state or receipt count.

## Running the test

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/repository-name-cycle-admission.test.ts --maxWorkers=1
```

## Scope and limits

No schema, conflict rule, account transfer authority or event routing changes
are made. The test uses the existing fixture's restricted installation control
login and tenant service login with directly seeded observations and makes no
GitHub requests. It does not prove live GitHub identity changes, automatic
event routing, cross-account transfer authority, `installation_target` rename
handling, production role provisioning or cancellation of already-running work.

In offline environments without local PostgreSQL binaries, the suite is skipped
unless `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` is set; execution against
a disposable PostgreSQL cluster must run on GitHub CI or a host with PostgreSQL
installed.
