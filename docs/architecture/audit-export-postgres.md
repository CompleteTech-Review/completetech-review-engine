# Tenant audit export against PostgreSQL

`apps/api/test/audit-export-postgres.test.ts` runs the server-only export seam with
`listTenantAuditEvents` over the owned disposable PostgreSQL fixture. The fixture
seeds more than one page of tenant rows, timestamp ties, submillisecond values around
the UTC range edges, and interleaved actors, actions, repository resources and a
second tenant. A direct fixture query independently orders and filters the expected
identities. The test also covers combined filters, output truncation, an empty range,
omission of raw details, denial before reader checkout, and a failure on the later page
with an unavailable result and no partial events.

Run it from the repository root with Node 24 and PostgreSQL 16 fixture binaries
available:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/api exec vitest run test/audit-export-postgres.test.ts --maxWorkers=1
```

Set `CTR_TEST_PG_BINDIR` if the fixture binaries are outside the default executable
path. Each `listTenantAuditEvents` page uses its own database transaction. The export
therefore does not represent one snapshot: concurrent inserts or retention changes can
affect what the pages observe. The owned fixture demonstrates the composition and
query behavior, not a deployed database or route authorization grant.
