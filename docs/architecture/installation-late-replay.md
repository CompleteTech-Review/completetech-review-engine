# Installation late delivery replay proof

`packages/db/test/installation-late-replay.test.ts` uses the owned disposable
PostgreSQL fixture (`startInstallationLifecycleFixture()`), the real
`openInstallationControlDatabase` control store, `openCommitSnapshotStore`, and
`openReviewExecutionStore` to verify delivery idempotency when older suspension
and resumption deliveries are redelivered after an intervening repository removal.

## Local invocation

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db test test/installation-late-replay.test.ts -- --maxWorkers=1
```

`DB_TESTS_REQUIRED=1` also enables the suite. When PostgreSQL binaries are not
on `PATH`, set `CTR_TEST_PG_BINDIR` to the PostgreSQL binary directory. Without
PostgreSQL binaries, the suite runs and fails when `CTR_FIXTURE_TESTS=1` or
`DB_TESTS_REQUIRED=1` is set; without either flag it is skipped.

## Sequence exercised

1. Activate an already-bound Review installation (`github_app_id = 201`,
   `github_installation_id = 101`) with two repositories (`301` retained and
   `302` removed) at revision `1`.
2. Admit and reserve a review run on repository `302` while both repositories
   are active and bound.
3. Suspend the installation (revision `2`, `suspended`), resume it with both
   repositories (revision `3`, `active`), then remove repository `302` (revision
   `4`, `active`).
4. Redeliver the original suspension with its original expected revision (`1`)
   and the original resumption with its original expected revision (`2`).
5. Repeat the entire sequence with an independent Planner installation
   (`github_app_id = 202`, `github_installation_id = 102`) activated on the same
   two repositories via its own restricted `planner_control` role and control
   store.

## What the test proves

- **Historical replay results vs. current state:** The redelivered suspension
  returns `{ status: 'replayed', revision: '2', state: 'suspended' }` and the
  redelivered resumption returns `{ status: 'replayed', revision: '3', state: 'active' }`,
  while the current binding and `installation_lifecycle_state` remain at
  revision `4` and `active`.
- **Audit row counts and repository bindings:** `installation_lifecycle_receipts`
  stays at exactly four rows (initial activation, suspension, resumption, and
  removal) with unchanged expected revisions. Repository `301` retains its
  Review binding, repository `302` stays unbound for Review, and neither
  repository is archived.
- **Removed work stays blocked; retained repository stays usable:** Executing
  the previously admitted, funded capture on removed repository `302` fails with
  `unavailable` before the callback runs and writes zero
  `review_execution_evidence` rows. Fresh work admitted, reserved, executed, and
  replayed on retained repository `301` completes once, replays without rerunning
  the callback, and writes exactly one `review_execution_evidence` row.
- **Cross-app isolation:** When an independent Planner binding is present on the
  same two repositories, its control binding, `installation_lifecycle_state`,
  single lifecycle receipt, and repository bindings for both `301` and `302`
  remain unchanged.

## Exclusions and limits

- Initial installation binding authority and automatic routing authority are
  excluded; the fixture starts from operator-seeded bindings.
- Live GitHub webhooks, retry delivery pipelines, production database grants,
  deployment behavior, and cancellation of already-running reviews are excluded.
- These are offline disposable PostgreSQL fixture assertions only.
