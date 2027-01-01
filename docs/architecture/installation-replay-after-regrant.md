# Installation replay after repository regrant

`packages/db/test/installation-replay-after-regrant.test.ts` uses the owned
disposable PostgreSQL fixture (`startInstallationLifecycleFixture()`), the real
`openInstallationControlDatabase` control store, `openCommitSnapshotStore`, and
`openReviewExecutionStore` to verify delivery idempotency when an earlier
repository removal and suspension are redelivered after the same numeric
repository rejoins the installation under the same name.

## Local invocation

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db test test/installation-replay-after-regrant.test.ts -- --maxWorkers=1
```

`DB_TESTS_REQUIRED=1` also enables the suite. When PostgreSQL binaries are not
on `PATH`, set `CTR_TEST_PG_BINDIR` to the PostgreSQL binary directory. Without
PostgreSQL binaries, the suite fails when `CTR_FIXTURE_TESTS=1` or
`DB_TESTS_REQUIRED=1` is set; without either flag it is skipped.

## Sequence exercised

1. Activate an already-bound Review installation (`github_app_id = 201`,
   `github_installation_id = 101`) with two repositories: `301`
   (`installation-org/example`, retained control) and `302`
   (`installation-org/regranted`, removed and later restored) at revision `1`.
2. Admit and reserve one review capture on each repository before the gap.
3. Remove repository `302` (revision `2`, `active`) and verify that execution
   and new admission fail for `302` while `301` remains bound.
4. Suspend the installation (revision `3`, `suspended`) and verify that
   execution refuses both `302` and `301`, and new admission fails for `301`.
5. Resume the installation with only `301` (revision `4`, `active`), then
   regrant repository `302` under the same numeric ID and full name (revision
   `5`, `active`).
6. Redeliver the original removal (`expected_revision = 1`) and the original
   suspension (`expected_revision = 2`) through separate fresh control database
   handles created with `fixture.store()`.
7. Admit, fund, execute, and replay a fresh capture on restored repository `302`,
   and execute the admitted capture on retained control repository `301`, via a
   fresh `openReviewExecutionStore`.

## What the test proves

- **Historical replay responses vs. current state:** Redelivering the original
  removal returns `{ status: 'replayed', revision: '2', state: 'active' }` and
  redelivering the original suspension returns
  `{ status: 'replayed', revision: '3', state: 'suspended' }`, while fresh reads
  and `installation_lifecycle_state` remain at revision `5` and `active`.
- **No duplicated audit receipts:** `installation_lifecycle_receipts` stays at
  exactly five rows (revisions `1` through `5`) with unchanged delivery IDs,
  expected revisions, revisions, and states.
- **Preserved identity and membership:** Both `301` and `302` retain their
  original internal repository UUIDs, numeric GitHub IDs, full names,
  `archived = false`, and active `review` bindings across removal, suspension,
  restoration, and late replays.
- **Gap refusal and post-restoration eligibility:** The pre-removal capture on
  `302` fails execution with `unavailable` without invoking the callback during
  both removal and suspension and writes zero `review_execution_evidence` rows.
  After restoration and late replays, a fresh capture on `302` completes once,
  replays without rerunning the callback, and writes one evidence row; the
  retained control repository `301` also completes with one evidence row.

## Exclusions and evidence limits

- No real GitHub webhook traffic, retry delivery pipeline, or admission policy
  changes are included; the fixture starts from operator-seeded bindings and
  uses synthetic observations only.
- Live GitHub App credentials, production PostgreSQL grants, deployment behavior,
  automatic initial installation binding, and cancellation of already-running
  reviews remain outside this suite.
- This document describes an offline disposable PostgreSQL test suite; running it
  requires PostgreSQL binaries via `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`
  (for example on GitHub CI).
