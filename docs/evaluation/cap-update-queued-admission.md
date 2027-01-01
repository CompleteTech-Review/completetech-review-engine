# Cap update racing with queued admission

`packages/db/test/cap-update-queued-admission.test.ts` exercises an authorized
`configureSpendCaps` reduction racing with a new `reserve_usage` call that waits
on the same `usage_ledger_accounts` row lock in an owned disposable PostgreSQL
database.

## Fixture assumptions

- Uses `startDisposablePostgres` and `runMigrations` with the existing migrations
  unchanged (no schema changes or payment services).
- Runs both connections under a restricted non-superuser, non-`BYPASSRLS` tenant
  role with `BEGIN ISOLATION LEVEL READ COMMITTED`, matching the tenant scope
  helpers in `spend-caps.pg.test.ts`.
- Uses only synthetic tenants, ledger accounts, review runs, reservations, and
  usage events:
  - Ledger balances: `review_unit_balance = 1000`,
    `monetary_balance_micros = 1000000`, `safety_reserve_units = 0`,
    `safety_reserve_micros = 0`.
  - Original caps: daily `5000`, monthly `10000`, run `6000` micros.
  - Reduced caps: daily `1500`, monthly `8000`, run `4500` micros.
  - Prior open reservation: `2000` micros reserved on the synthetic run with
    `1000` micros of recorded usage.
  - Queued reservation: `2000` micros on the same account and run (fits under
    `5000` daily with `4000` total, exceeds `1500` reduced daily).
- Synchronizes by polling `pg_catalog.pg_stat_activity` for
  `wait_event_type = 'Lock'` on the admission backend PID (bounded at 200 checks,
  25 ms apart) before committing or rolling back the cap update.
- Preserves existing isolation-level behavior: `READ COMMITTED` re-reads
  committed cap values after the lock wait; no retry or trigger semantics are
  altered.
- Bounded cleanup in `finally` rolls back any open transaction and awaits any
  in-flight admission before releasing clients and closing the disposable
  database.

## Assertions

- **Commit path**: the queued admission fails with `cap:daily` (SQLSTATE
  `53400`), ledger balances are unchanged, only the prior reservation exists,
  exactly one matching `configuration.spend_caps_updated` audit event is written
  with `occurred_at = updated_at`, `readSpendHeadroom` reflects the reduced caps
  (`dailyRemainingMicros = 500`), and `evaluateSpendGate` allows `500` and
  denies `600` with `['daily_cap']`.
- **Rollback path**: the queued admission succeeds under the original caps,
  ledger balances remain unchanged, both reservations exist, no cap audit event
  is written, `readSpendHeadroom` reflects the original caps minus both
  commitments (`dailyRemainingMicros = 2000`), and `evaluateSpendGate` allows
  `600` and denies `1001` with `['reservation_exhausted']`.

## Local command

Run against owned disposable PostgreSQL when PostgreSQL binaries are available:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/cap-update-queued-admission.test.ts --maxWorkers=1
```

Without `CTR_FIXTURE_TESTS=1` (or `DB_TESTS_REQUIRED=1`), the PostgreSQL test
block is skipped. Production administrator grants, API/dashboard exposure, and
runtime paid-call claim/dispatch integration remain open outside this test.
