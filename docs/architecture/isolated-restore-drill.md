# Isolated PostgreSQL restore rehearsal

`packages/db/test/isolated-restore-drill.test.ts` runs a local logical backup and
restore rehearsal against two independent, owned disposable PostgreSQL instances.
It creates related synthetic parent and child rows plus a committed recovery marker,
then writes a second marker after the dump. The custom format archive is restored
into the empty target instance. Independent target reads verify the recovered marker,
the absence of the later marker, both related rows, and the primary key, unique,
foreign key, and check constraints.

The report records the difference between the backup marker's commit time and the
simulated incident time as the recovery point gap in seconds. Restore time is measured
from the start of `pg_restore` through successful independent verification, in seconds.
No successful measurement is returned when dump, restore, or verification fails.
Subprocesses have a 30 second deadline. The fixture owners close both PostgreSQL
instances on every test exit, and the helper removes its temporary archive directory.

## Prerequisites and rerun

Use Node 24, pnpm 10, and locally installed PostgreSQL 16 fixture utilities, including
`initdb`, `pg_ctl`, `pg_dump`, and `pg_restore`. If the utilities are not on `PATH`, set
`CTR_TEST_PG_BINDIR` to their bin directory. From the repository root, run:

```bash
. ~/tools/env
pnpm install --frozen-lockfile --prefer-offline
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/isolated-restore-drill.test.ts --maxWorkers=1
```

The drill starts its own PostgreSQL instances and does not read `DATABASE_URL`,
production data, or external storage. It leaves no database cluster or archive behind.

This proves a local logical restore rehearsal and its measured gap and elapsed time.
It does not establish operational RPO or RTO acceptance for production. Operations
must define the production objectives and approve evidence from the production
environment; those acceptance decisions remain open.
