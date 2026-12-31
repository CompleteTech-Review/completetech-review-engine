# Inspecting populated developer mock ledger runs

The worker PostgreSQL integration test verifies the documented inspection command
against committed rows in its owned disposable database. It invokes
`pnpm --silent --filter @ctr/db inspect:mock-ledger <run-uuid>` as a child process
with `DATABASE_URL` set to that database and PostgreSQL connection options selecting
the fixture schema. The child has a 10 second deadline. Its dedicated login can use
the fixture schema and select `usage_events` only; it cannot post or change ledger
records. The command itself applies the fixed developer tenant filter and read-only
transaction.

Run the populated-database check locally from the repository root with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/mock-ledger.test.mjs --maxWorkers=1
```

The test compares JSON output with committed event IDs, tenant and run IDs,
reservation IDs, units, zero cost, idempotency keys and terminal details. It repeats
inspection after replay, checks a second run independently, and verifies that an
uncommitted run and an unknown UUID return empty arrays. It then retries the
rolled-back run and checks the newly committed event. The integration uses the
owned disposable PostgreSQL fixture and requires the configured local PostgreSQL
test binaries; it does not require a customer database or change application grants.
