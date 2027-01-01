# Installation suspension rollback and retry proof

`packages/db/test/installation-rollback-retry.test.ts` uses
`startInstallationLifecycleFixture()` and the real installation control store to
verify that a failed suspension cannot leave lifecycle state partially updated.
The fixture activates Review with two repositories and preserves a Planner
binding on one repository as a cross-app control.

The test installs a disposable PostgreSQL trigger on lifecycle receipt insertion.
It raises only for the selected delivery, after the lifecycle function has
attempted its repository, installation, and revision changes. An independent
admin connection then verifies that revision, active state, suspension timestamp,
both repository bindings, Review route count, and receipt count equal the
pre-call snapshot. The trigger is removed, and a fresh control store retries the
same request. The retry produces one suspension and one new receipt, clears all
Review routes, preserves the Planner binding, and replays without additional
changes.

This covers a transaction failure raised by PostgreSQL during receipt insertion:
the server rolls back the function's earlier writes. It is distinct from the
simulated COMMIT response tests in `tenant-rls.test.ts`, which exercise a
successful server commit whose acknowledgment is delayed or lost. Those tests
cover uncertainty at the client connection boundary; this proof checks atomic
rollback after an actual server-side statement error.

## Disposable PostgreSQL command

The test is skipped unless `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`. Run it
against its owned disposable PostgreSQL instance with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/installation-rollback-retry.test.ts --maxWorkers=1
```

Set `CTR_TEST_PG_BINDIR` if PostgreSQL binaries are not on `PATH`. The fixture
owns the cluster and removes it in `finally`, including when the failure
injection or assertions fail. No migrations, webhook code, or live installation
data are changed.
