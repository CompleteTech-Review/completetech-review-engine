# Suspended retry accounting

`packages/db/test/suspended-retry-accounting.test.ts` covers the gap between an
interrupted mock execution attempt and its subsequent retry after an installation
is suspended. It reuses the disposable installation lifecycle fixture
(`startInstallationLifecycleFixture`), `openCommitSnapshotStore`, and
`openReviewExecutionStore` with the existing fixture grants, transaction boundaries,
and tenant policies unchanged.

## Local command

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db test test/suspended-retry-accounting.test.ts -- --maxWorkers=1
```

`DB_TESTS_REQUIRED=1` also enables the suite. When PostgreSQL binaries are not on
`PATH`, set `CTR_TEST_PG_BINDIR` to the PostgreSQL binary directory. Without either
flag, the test is skipped.

## Scenario

1. Activate the already-provisioned installation binding, admit a pull request
   snapshot, and fund the tenant with a `usage_ledger_accounts` row and a
   `usage_reservations` row for the run.
2. Start a mock execution attempt and throw before the transaction commits. Verify
   that the callback ran once, the `review_runs` row rolled back to its pre-attempt
   `status`, `decision`, and `started_at`, and no `review_execution_evidence` or
   `usage_events` rows were written.
3. Apply a `suspended` lifecycle observation.
4. Retry the interrupted run through a fresh `openReviewExecutionStore` instance.
   Verify that execution fails with `TenantDatabaseError` (`reason: 'unavailable'`),
   the executor callback never runs, and receipt, reservation, and usage counts stay
   unchanged.
5. Replay the suspension delivery and verify the same `replayed` response, binding
   revision, and ledger counts.
6. Resume the installation with an authoritative `active` observation, admit and
   reserve fresh work, execute it once, and replay both the execution and the
   unsuspend delivery. Verify that exactly one `review_execution_evidence` row
   survives for the fresh run, zero remain for the interrupted run, and reservation
   and `usage_events` counts remain unchanged for this non-developer tenant.

## Exclusions and limits

- Initial installation provisioning and billing settlement are excluded; the test
  starts from the fixture's already-provisioned binding and records synthetic
  `usage_reservations` rows only.
- `post_developer_mock_usage()` in `0062_mock_ledger.sql` only auto-posts
  `usage_events` for the fixed developer fixture tenant. Because the disposable
  fixture creates a random non-developer tenant, unchanged `usage_events` counts
  do not prove automatic billing posting or settlement behavior.
- These are offline disposable PostgreSQL fixture assertions and require PostgreSQL
  binaries to execute. They were not executed in an environment without PostgreSQL
  binaries or Docker, and they do not verify live GitHub deliveries, production
  database grants, deployment behavior, or cancellation of reviews already running
  when suspension commits.
