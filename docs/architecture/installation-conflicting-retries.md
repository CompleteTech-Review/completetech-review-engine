# Conflicting retries for the same installation delivery ID

`packages/db/test/installation-conflicting-retries.test.ts` extends the
installation lifecycle race coverage in
[`installation-delivery-contention.md`](installation-delivery-contention.md),
[`installation-competing-transitions.md`](installation-competing-transitions.md),
and [`installation-late-replay.md`](installation-late-replay.md) to verify what
happens when two **different valid observations** share the same delivery UUID
and initial revision (`0`).

## Scenarios covered

Using `startInstallationLifecycleFixture()` with two independent review control
stores, a promise barrier, and a separately provisioned `planner` binding
(`github_app_id = 202`, `github_installation_id = 102`, restricted
`planner_control` role):

1. **Concurrent race (same delivery UUID, revision `0`):**
   - Releases a valid `suspended` observation (no repositories,
     `suspendedAt` set) and a valid `active` metadata update (repositories `301`
     and `302`, with `302` archived on `develop`) together against the same
     `deliveryId` and captured binding.
   - Asserts exactly one call returns `{ status: 'applied', revision: '1', ... }`
     and the other rejects with `InstallationControlDatabaseError('unavailable')`
     (migration `0034` raises SQLSTATE `23505` on `prior.observation <> observation`).

2. **Deterministic arrival orders (`suspension-first`, `metadata-first`):**
   - Commits the first valid observation at revision `1` and confirms the
     conflicting observation carrying the same delivery UUID is rejected with
     `unavailable`.

3. **Receipt, convergence, state, and scope verification:**
   - Confirms `installation_lifecycle_receipts` holds exactly one row for the
     review installation, matching the shared `delivery_id`, expected revision
     `0`, revision `1`, winning state, winning `observation` payload, and
     PostgreSQL-computed SHA-256 digest.
   - Confirms only an exact replay of the winning request returns
     `{ status: 'replayed', revision: '1', state: winner }`, while retrying the
     conflicting observation continues to fail with `unavailable`.
   - Verifies review `repository_installation_bindings`, `webhook_installation_routes`,
     and `installations.suspended_at` match only the winning observation.

4. **Advance revision and repeat both retries through reopened stores:**
   - Advances the review installation to revision `2` with a fresh delivery UUID
     moving to the opposite state (`active` with repository `301` if suspension
     won, or `suspended` with no repositories if metadata won).
   - Closes and reopens both review control stores and the independent planner
     control store.
   - Replays the winning revision `0` request and confirms it returns the
     historical revision `1` result without reverting revision `2`.
   - Retries the conflicting revision `0` request and confirms it still rejects
     with `unavailable`.
   - Checks that review receipt count is exactly `2`, review state and scope
     remain at revision `2`, and the independent planner binding (`read()`,
     `installation_lifecycle_state`, single receipt, and repository bindings for
     `301` and `302`) is unchanged throughout.

## Disposable PostgreSQL fixture command

The suite is skipped unless `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`. To
run it against an owned disposable PostgreSQL instance (with PostgreSQL binaries
available on `PATH` or via `CTR_TEST_PG_BINDIR`):

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/installation-conflicting-retries.test.ts --maxWorkers=1
```

If PostgreSQL binaries live outside `PATH`, pass `CTR_TEST_PG_BINDIR=/path/to/bin`
alongside `CTR_FIXTURE_TESTS=1`.

## Scope and limitations

- This suite exercises only the database control capability and migration `0034`
  in a disposable local PostgreSQL cluster with operator-seeded synthetic
  bindings.
- It does not edit schemas or runtime code, use real GitHub installations, or
  cover webhook ingress, initial binding provisioning, automatic routing
  authority, or cancellation of already-running reviews.
- Environments without PostgreSQL binaries skip the suite unless
  `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` is set (in which case it fails
  for lack of PostgreSQL binaries); full database execution runs in CI on
  PostgreSQL 16.
