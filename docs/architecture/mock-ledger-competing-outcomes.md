# Competing terminal outcomes for one developer mock reservation

`apps/worker/test/mock-ledger-competing-outcomes.test.mjs` exercises concurrent
terminal outcomes against one admitted developer fixture reservation using the
real `openReviewExecutionStore` implementation and the disposable PostgreSQL
setup from `startReviewExecutionFixture`.

## Scenarios covered

1. **First writer commits `failed`, waiting caller offers `incomplete`.** The
   first callback is held open on an in-process deferred barrier until the
   second caller is observed waiting on `pg_advisory_xact_lock` in
   `pg_catalog.pg_stat_activity`. After releasing the barrier, the first caller
   commits `failed` (`replayed: false`) and the waiting caller returns the
   committed `failed` receipt as a replay (`replayed: true`) without running
   its callback.
2. **Reversed winning outcome (`incomplete` wins, waiting caller offers
   `failed`).** The same barrier choreography verifies that whichever valid
   terminal outcome commits first determines the run status (`blocked`),
   receipt, and single usage event; the waiting caller observes that same
   committed evidence.
3. **First writer rolls back while a second caller waits.** The first callback
   throws after the second caller is observed waiting on the advisory lock. The
   first transaction rejects with `reason: 'unavailable'` and leaves no receipt
   or usage event. The waiting caller then executes, commits `cancelled`, and
   posts the single usage event.

For every scenario, the suite observes both callers' results, callback counts,
the persisted `review_runs` row, `review_execution_evidence` receipt, open
`usage_reservations` row, `usage_events` row, and `inspectMockLedger` output
together. A subsequent replay offering a different terminal outcome must not
execute its callback and must return the exact same digest, outcome, and ledger
row.

## Coordination and cleanup

- Callers are synchronized with deferred barriers and a `pg_stat_activity` check
  for `wait_event_type = 'Lock'` on `pg_advisory_xact_lock` rather than timing
  sleeps.
- Every wait uses a bounded deadline, and `finally` blocks always release the
  barrier and settle both caller promises before tearing down the disposable
  fixture.

## Running the suite

Requires PostgreSQL binaries (owned disposable PostgreSQL via
`startReviewExecutionFixture`):

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/mock-ledger-competing-outcomes.test.mjs --maxWorkers=1
```

Without `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`, the suite is skipped.
`apps/worker/vitest.config.ts` includes the file so Vitest discovers it when
run directly. `.github/workflows/ci.yml` was left unchanged in this scoped
change, so CI will not execute it in the PostgreSQL job until added there in a
follow-up.

## Scope

Coverage is strictly limited to the reserved synthetic developer fixture
(`DEVELOPER_FIXTURE_TENANT_ID`, `requested_units = 1.0000`,
`requested_cost_micros = 0`, `status = 'reserved'`). Reservations remain open.
Settlement, refunds, production billing, pricing, and non-developer mock
tenants are out of scope and unchanged.
