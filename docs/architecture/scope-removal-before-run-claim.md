# Repository scope removal before execution claim

`packages/db/test/scope-removal-before-run-claim.test.ts` reuses the owned
PostgreSQL installation lifecycle fixture to verify what happens when a
repository is removed from an active installation's scope while an already
admitted execution for that repository is waiting for its claim.

## Scenario

1. An active installation is reconciled with two repositories (`301`
   `installation-org/example` and `302` `installation-org/retained`).
2. Verified captures are admitted and funded usage reservations are created for
   both repositories.
3. Adapting the lock barrier from `suspension-before-execution-claim.test.ts`,
   the test holds the pull-request snapshot advisory lock for repository `301`
   until the production execution store is observed waiting on
   `pg_advisory_xact_lock` under `lifecycle_review_service`.
4. While that run is blocked, the lifecycle store reconciles the active
   installation's scope down to only repository `302`, advancing the revision
   from `1` to `2`.
5. The lock barrier is released. When the waiting transaction resumes, it
   revalidates `repository_installation_bindings` under `FOR SHARE` and refuses
   the claim with `TenantDatabaseError` (`reason: 'unavailable'`).
6. A retry attempt for the removed repository is refused the same way. Neither
   attempt invokes its execution callback, writes `review_execution_evidence`,
   advances `review_runs.status` past `admitted`, or posts to `usage_events`.
7. The funded retained sibling (`302`) still executes to `completed` with one
   `review_execution_evidence` row.
8. Redelivering the removal observation with the same delivery ID returns
   `replayed` at revision `2` and state `active`. The durable
   `installation_lifecycle_receipts` row remains at revision `2` with no
   duplicate receipt.

The test cleans up its lock client and disposable fixture in `finally` and
`afterEach` even if an assertion fails.

## Waiting work versus executing work

- **Waiting work (covered here):** An admitted run that has not yet committed
  its execution claim checks `repository_installation_bindings` after waiting on
  the snapshot advisory lock. If the repository was removed from the
  installation scope before that claim check, both the waiting attempt and any
  retry are blocked without running the callback or recording terminal evidence.
- **Already executing work (not covered here):** Once a run's execution claim
  transaction has already committed before scope removal, this claim-time gate
  has already passed. Stopping or suppressing work that is already in flight
  requires a separate mid-run cancellation policy.

## Scope and limitations

- Automatic `usage_events` posting in `0062_mock_ledger.sql` applies only to the
  fixed developer fixture tenant. With this random fixture tenant, the test
  verifies that `usage_events` remains unchanged and relies on
  `review_execution_evidence` and `review_runs.status` to distinguish the
  blocked run from the completed sibling.
- Mid-run cancellation policy is excluded.
- Automatic webhook routing and live GitHub delivery are excluded; scope
  reconciliation is driven directly through the lifecycle store.
- The test runs with `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` and requires
  the PostgreSQL binaries used by the owned disposable fixture.
