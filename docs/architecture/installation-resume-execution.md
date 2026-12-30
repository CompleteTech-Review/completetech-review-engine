# Installation resume execution proof

`packages/db/test/suspended-installation-execution.test.ts` extends the disposable
PostgreSQL suspension scenario through resumption using the existing lifecycle
control store, `openCommitSnapshotStore`, and `openReviewExecutionStore`.

## Local command

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db test test/suspended-installation-execution.test.ts -- --maxWorkers=1
```

`DB_TESTS_REQUIRED=1` also enables the suite. When PostgreSQL binaries are not on
`PATH`, set `CTR_TEST_PG_BINDIR` to the PostgreSQL binary directory. Without
PostgreSQL binaries, the suite runs and fails when `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` is set; without either flag it is skipped.

## What the test proves

- Both the blocked capture and the active control receive valid synthetic
  `usage_reservations` before suspension so missing funding cannot explain refusal.
- The active control completes before suspension.
- Suspending the installation removes the Review binding without archiving the
  repository or removing the Planner binding.
- Executing the previously admitted, funded capture while suspended fails with
  `unavailable` before the callback runs and writes no `review_execution_evidence`
  or `usage_events`.
- Replaying the suspension delivery returns `replayed` without changing state or
  adding receipts.
- Applying an authoritative `active` observation at the current binding revision
  restores the repository Review binding and records exactly one new lifecycle
  receipt for resumption.
- Fresh work admitted, reserved, executed, and replayed after resumption completes
  once, replays without rerunning the callback, and retains exactly one
  `review_execution_evidence` row while the blocked capture stays at zero.
- Replaying the unsuspend delivery returns `replayed` without adding another
  lifecycle receipt.

## Limits

- `post_developer_mock_usage()` in `0062_mock_ledger.sql` only auto-posts
  `usage_events` for the fixed developer fixture tenant
  (`4bceca2b-8246-84fa-be81-1d9a5f874e6e`). Because
  `startInstallationLifecycleFixture()` creates a random tenant, the test asserts
  `usage_events` stays unchanged rather than claiming an automatic `usage_events`
  posting for the new run.
- Old-capture recovery policy and production SQL are unchanged.
- These are offline disposable PostgreSQL fixture assertions only. They do not
  verify live GitHub deliveries, production database grants, deployment behavior,
  or cancellation of reviews already running when suspension commits.
