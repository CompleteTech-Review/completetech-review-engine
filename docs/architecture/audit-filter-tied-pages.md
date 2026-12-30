# Filtered audit pages with tied occurrence times

`change-audit.test.ts` exercises `listTenantAuditEvents` against the existing owned,
disposable PostgreSQL fixture through its checked tenant connection. The test inserts
deterministic audit IDs with equal occurrence timestamps, plus an entry one microsecond
earlier. It combines category, actor and SHA filters with a page size smaller than the
tie group and asserts exact descending ID order, complete coverage without repeats and
a null cursor at the end. Matching rows for another tenant, another actor and another
SHA verify that the filters stay combined and tenant scoped. Inserts leave the fixture's
append-only triggers and row-level security enabled.

Run this PostgreSQL integration test locally from the repository root with Node 24 and
PostgreSQL 16 fixture binaries available:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/change-audit.test.ts --maxWorkers=1
```

Set `CTR_TEST_PG_BINDIR` when the fixture binaries are not on the default executable
path. This test demonstrates keyset paging across equal timestamps using the UUID tie
breaker and microsecond cursor value; it does not exercise a deployed database.
