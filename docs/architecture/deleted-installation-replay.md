# Deleted installation replay and execution gate

`packages/db/test/deleted-installation-replay.test.ts` uses
`startInstallationLifecycleFixture` with two independent installation control
stores, `openCommitSnapshotStore`, and `openReviewExecutionStore` to verify
deletion at the execution and admission boundaries. Existing contention tests
in `packages/db/test/installation-delivery-contention.test.ts` stop at
suspension and reactivation.

## Local command

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/deleted-installation-replay.test.ts --maxWorkers=1
```

`DB_TESTS_REQUIRED=1` also enables the suite. When PostgreSQL binaries are not
on `PATH`, set `CTR_TEST_PG_BINDIR` to the PostgreSQL binary directory. Without
either flag, the suite is skipped.

## What the test proves

- An initial `active` observation is committed at revision `1` through the
  restricted installation control store.
- A synthetic snapshot is admitted while active and given a valid
  `usage_reservations` row so missing funding cannot explain refusal.
- A `deleted` observation with `suspendedAt: null` and empty repository
  membership commits at revision `2`.
- Executing the previously admitted snapshot through `openReviewExecutionStore`
  fails with `unavailable` before the review callback runs and creates no
  `review_execution_evidence` or `usage_events`.
- Admitting a fresh snapshot through `openCommitSnapshotStore` fails with
  `SnapshotAdmissionError` (`missing_binding`) and creates no new
  `review_runs` row.
- Replaying the deletion delivery from an independent control store returns
  `replayed` with revision `2` and state `deleted`.
- Replaying the earlier active delivery returns `replayed` with its original
  revision `1` and state `active` without restoring the deleted binding.
- Current lifecycle state stays `deleted` at revision `2`, receipt rows stay
  exact (`1` active, `2` deleted), and usage/evidence/run counts remain
  unchanged.
- All database clients and the disposable PostgreSQL cluster are closed via
  `fixture.close()`.

## Limits

- Registration, initial installation binding, and live webhook/routing delivery
  are out of scope; the fixture provisions the initial binding directly.
- These are offline disposable PostgreSQL fixture assertions only. They do not
  verify live GitHub deliveries, production database grants, deployment
  behavior, or cancellation of reviews already running when deletion commits.
