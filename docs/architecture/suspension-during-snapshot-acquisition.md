# Suspension during snapshot acquisition

`packages/db/test/suspension-during-snapshot-acquisition.test.ts` reuses
`startInstallationLifecycleFixture`, `openCommitSnapshotStore`,
`openReviewExecutionStore`, and the real `openInstallationControlDatabase` control
store to exercise what happens when a suspension delivery arrives after snapshot
admission has locked the installation and entered its capture callback.

## Lock order

1. **Snapshot admission** (`openCommitSnapshotStore().admit`) runs inside the
   tenant transaction and acquires:
   - the PR advisory mutex `pg_advisory_xact_lock(hashtextextended('snapshot:' || tenantId || ':' || repositoryId || ':' || pullNumber, 0))` via `lockSnapshotPullRequest`;
   - `FOR SHARE` on `installations`, then `FOR SHARE` on `repositories`, then `FOR SHARE OF b` on `repository_installation_bindings` via `resolveSnapshotBinding`;
   - the external `capture` callback runs while those locks remain held (with a 30-second abortable lifetime).
2. **Lifecycle transition** (`installation_lifecycle_apply` called by
   `openInstallationControlDatabase().apply`) acquires:
   - `FOR SHARE OF g` on `installation_control_grants`;
   - `FOR UPDATE` on `installations`.

Because admission holds `FOR SHARE` on `installations` while executing `capture`, a
concurrent suspension blocks on `FOR UPDATE` on `installations` until the admission
transaction commits or rolls back. In the test, this wait is observed directly in
`pg_catalog.pg_stat_activity` (`usename = fixture.role`, `wait_event_type = 'Lock'`,
`query LIKE '%installation_lifecycle_apply%'`).

Note that `openInstallationControlDatabase` sets `lock_timeout = '2000ms'`,
`statement_timeout = '4000ms'`, and `idle_in_transaction_session_timeout = '5000ms'`
for each control transaction, while `openCommitSnapshotStore` allows up to 30 seconds
for acquisition. If acquisition holds `FOR SHARE` longer than the control
transaction's `lock_timeout`, the suspension attempt fails with
`InstallationControlDatabaseError('unavailable')` and must be retried by the caller.

## Guarantees verified

- **Successful capture release:** Once the paused capture returns valid metadata,
  admission finishes committing the PR, snapshot, and run. The waiting suspension
  then acquires `FOR UPDATE`, unbinds the suspended app, marks `installations.suspended_at`,
  advances the lifecycle revision, and commits. After suspension commits:
  - the previously admitted run (even with a funded usage reservation) is refused
    by `openReviewExecutionStore().run` with `TenantDatabaseError('unavailable')`,
    its execution callback never runs, and zero `review_execution_evidence` rows
    are written;
  - a fresh admission for another PR fails with `SnapshotAdmissionError('missing_binding')`
    without invoking its capture callback;
  - replaying the same suspension delivery returns `{ status: 'replayed', revision, state: 'suspended' }`
    without advancing the revision or inserting another `installation_lifecycle_receipts` row.
- **Cancelled capture:** When the caller aborts the capture `AbortSignal` while
  suspension is waiting, admission rejects with `SnapshotAdmissionError('unavailable')`
  and rolls back, releasing `FOR SHARE` so suspension commits. After suspension commits:
  - zero `pull_requests`, `commit_snapshots`, and `review_runs` rows remain for the
    cancelled capture;
  - a fresh admission for another PR fails with `SnapshotAdmissionError('missing_binding')`
    without invoking its capture callback;
  - replaying the same suspension delivery returns `{ status: 'replayed', revision, state: 'suspended' }`
    without advancing the revision or inserting another receipt row.

## Running and scope

The test runs with `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` and requires the
PostgreSQL binaries used by `startInstallationLifecycleFixture`. When neither flag is
set, the suite is skipped. It does not change routing, initial installation binding,
database schema, or live sandbox verification, and it does not cancel work whose
execution claim committed before suspension.
