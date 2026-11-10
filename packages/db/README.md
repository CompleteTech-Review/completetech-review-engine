# @ctr/db

Postgres schema and migrations for CompleteTech Review. No other package imports `pg`
directly; the boundary rule in `.dependency-cruiser.cjs` enforces that.

## Migrations

- Files are `NNNN_lower_snake_name.sql`, applied in version order.
- Each migration runs in its own transaction after a session advisory lock.
- `schema_migrations` records the version, filename, checksum and timestamp.
- Re-running is a no-op; editing an applied migration fails the run.
- Every tenant-scoped table carries `tenant_id`, and composite foreign keys make a
  cross-tenant reference a database error rather than an application bug.

## Commands

```bash
# from the repository root, with the local stack running
DATABASE_URL=postgres://ctr:ctr@localhost:5432/ctr pnpm --filter @ctr/db migrate

# integration tests; a real Postgres is required
DATABASE_URL=postgres://ctr:ctr@localhost:5432/ctr pnpm --filter @ctr/db test
```

The disposable database must have `btree_gist` installed in `public`. CI provisions it
before tests; a fresh local Compose database provisions it at initialization. Existing
local volumes do not rerun initialization scripts. The extension is shared and is not
owned or removed by a fixture.

The test suite creates a random schema, applies the migrations, exercises the unique
and composite foreign-key invariants, verifies idempotency and checksum protection,
then drops the schema. It never touches another schema.

## Adding a migration

1. Add the next `NNNN_name.sql` file. Never edit an applied file.
2. Keep the schema additive and backward compatible; a destructive change needs an
   approved rollout plan.
3. Add or update the integration test for the invariant you introduced.
4. Run the migration and tests against a real Postgres before opening the PR.

## Migrations on populated databases

`runMigrations` (`packages/db/src/migrations.ts`) applies every migration file inside
its own `BEGIN` … `COMMIT`. That keeps each file atomic, but it also means the runner
can never execute `CREATE INDEX CONCURRENTLY` or `VALIDATE CONSTRAINT`: PostgreSQL
refuses both inside a transaction block. There is no runner mode that opts a single
file out of the wrapper, so a migration that needs `CONCURRENTLY` on an already
populated table cannot go through the normal path at all.

The plain forms are not an acceptable substitute on a populated table:

- `ALTER TABLE … ADD CONSTRAINT … UNIQUE (…)` builds its backing index while holding
  an `ACCESS EXCLUSIVE` lock, blocking all reads and writes for the whole index
  build. That is fine on the small tables the early migrations created — see the
  comment on the `repositories` business key in `0002_review_schema.sql` — and not
  fine once the table is large and busy.
- For foreign keys, the non-blocking path is
  `ADD CONSTRAINT … FOREIGN KEY (…) REFERENCES … NOT VALID` (a fast, catalog-only
  change that does not scan the table) followed by
  `ALTER TABLE … VALIDATE CONSTRAINT …`, which scans the table under
  `SHARE UPDATE EXCLUSIVE` and keeps reads and writes flowing.

### Pattern for a unique constraint added later

Apply the concurrent statements manually against the populated database, then
register the migration's checksum so the runner records the file as applied without
executing it there. The runner and the file stay consistent, and fresh databases
(CI, local dev) still get the identical schema through the normal path.

1. Author `packages/db/migrations/NNNN_name.sql` with the plain transactional form —
   what a fresh, empty database should run:

   ```sql
   ALTER TABLE webhook_deliveries
     ADD CONSTRAINT webhook_deliveries_tenant_id_delivery_id_key UNIQUE (tenant_id, delivery_id);
   ```

2. In the same maintenance window, before the release that ships the file reaches
   the populated environment, apply the concurrent equivalents directly with `psql`
   (autocommit — no explicit transaction, which is the whole point):

   ```sql
   CREATE UNIQUE INDEX CONCURRENTLY webhook_deliveries_tenant_id_delivery_id_key
     ON webhook_deliveries (tenant_id, delivery_id);
   ALTER TABLE webhook_deliveries
     ADD CONSTRAINT webhook_deliveries_tenant_id_delivery_id_key
     UNIQUE USING INDEX webhook_deliveries_tenant_id_delivery_id_key;
   ```

   `CREATE INDEX CONCURRENTLY` builds the index without blocking writes; the
   `USING INDEX` swap converts it into a constraint in a fast catalog-only step
   that still takes a brief `ACCESS EXCLUSIVE` lock — give it a small
   `lock_timeout` and retry if it queues behind longer lock holders. Name the
   index after the constraint: with `USING INDEX` the constraint inherits the
   index's name. If the concurrent build fails it leaves an `INVALID` index
   behind; `DROP INDEX CONCURRENTLY` it and retry.

3. Compute the file's checksum and register it in `schema_migrations` — the exact
   row the runner would have written:

   ```bash
   sha256sum packages/db/migrations/NNNN_name.sql
   ```

   ```sql
   INSERT INTO schema_migrations (version, name, checksum)
   VALUES ('NNNN', 'NNNN_name.sql', '<sha256 hex digest from the step above>');
   ```

Once registered, the runner sees a matching checksum and skips the file on that
database instead of re-running the locking form against the populated table. The
checksum guard still protects the manual row: if the file is edited after it was
applied this way, the next run fails with "changed after it was applied", exactly
as for any other migration. A later foreign key follows the same flow, with the
`NOT VALID` + `VALIDATE CONSTRAINT` pair as the manual step 2.

## Disposable rollback fixtures

The test-only helper in `test/support/migration-fixture.ts` starts an owned disposable
PostgreSQL cluster for each fixture and creates a randomly named schema. A watchdog
directly owns the postmaster and stops it on fixture completion or supervisor death.
On Linux, `setpriv` supplies a parent-death signal for the postmaster if the watchdog
is killed after startup; the supervisor then removes its exact owned cluster directory.
If both supervisor and watchdog are forcibly killed after startup, the parent-death
signal stops the postmaster but the owned temporary directory can remain. To clean up, identify the exact
fixture root you own and inspect its `data/postmaster.pid`; verify any recorded live
process belongs to your user and that exact data directory before stopping it with the
matching `pg_ctl -D <exact-root>/data -m fast -w stop`. Once it is stopped and the path
and ownership are verified, remove only that exact root. Do not use wildcard cleanup or
signal a process based on a pidfile alone.
An interruption during startup can also leave an incomplete root; verify it the same way.
Migrations use a separately authenticated restricted role with no database or public
schema creation privilege, role membership, or elevated role attributes. Preflight
refuses reachable privileged security-definer routines, and role settings and default
privileges are checked after operations. The cluster, including any role state left by
a terminated client, is discarded as a unit. This is a database isolation boundary,
not an operating-system sandbox for arbitrary SQL or an interface for customer data.
PostgreSQL executes fixture SQL in an atomic server context, and
database-wide large objects are detected as unsupported state. Fresh operation sessions,
UTF-8/C locale and UTC timezone keep catalog capture independent of previous SQL.
Some future SQL may be valid as a top-level transaction but unsupported in this
server context; fixture execution then fails rather than falling back to direct SQL.
Harness queries resolve names through `pg_catalog` and `pg_temp`; protected helper
functions call qualified PostgreSQL deparsers with the fixture visible only to preserve
canonical output. Migration and inverse SQL retain their documented fixture paths.
It checks the complete migration history and matching
up checksums, requires every corresponding `.down.sql` file, and refuses rollback
when fixture tables contain data. It serializes with the forward runner and executes
all down statements and history updates in one transaction. Catalog snapshots omit
migration history and shared extension objects. They include fixture schema ownership,
ACLs and comments; tables and views, ordered column metadata, constraints, indexes,
routines and their settings, triggers (including internal trigger state), sequences and
ownership, composite types, RLS and policies. Unhandled fixture-owned classes and
features, including domains, enums, aggregates, foreign tables, partitioning, custom
rules, security labels, schema default privileges, publication membership and names
that make catalog keys ambiguous, typed tables, and explicit extension dependencies
fail closed. A literal normalization placeholder or a random fixture identifier in
user-authored catalog text is refused rather than normalized away. The fixture
validates migration-history table metadata separately while excluding its rows. Shared
extension state is outside this fixture comparison. The inventory check runs before CI
migration tests and rejects unreviewed up-file checksum changes before executing them.
Review migration SQL and baseline changes for their intended effects as well.
Down statements use the fixture schema and `pg_catalog` as their search path, and
row-security filtering is disabled for the empty-table probes. Required extensions
must already exist outside the fixture schema before applying migrations. Extension
functions are omitted from catalog snapshots; fixture teardown refuses to drop a
schema that owns an extension. Extension SQL and other migration SQL remain trusted
input, not an operating-system sandbox.

This is infrastructure for CI fixtures, not a production rollback command. All current migrations have test-only inverses. CI round-trips the actual migration
directory and each discovered prefix, including comparisons after reversing each
individual migration. CI also requires a one-to-one match between forward files and
inverse filenames. The required database CI job checks the committed up-file inventory before executing
its database tests, then separately applies the actual migration
directory in a fresh PostgreSQL 16 fixture and compares its catalog and up-file
checksums with `test/fixtures/migration-catalog-pg16.json`. A missing or stale baseline,
unsupported object, or catalog mismatch fails the job. This gate checks a disposable
fixture at build time; it does not monitor deployed databases. Production remains
forward-only: repair deployed schemas with a new migration.

Install PostgreSQL server binaries, extension files and Linux `setpriv` locally. Set `CTR_TEST_PG_BINDIR`
to their absolute binary directory if `pg_config --bindir` does not identify the
intended version. The database job installs PostgreSQL 16 binaries explicitly; missing
binaries fail configured fixture tests. The fixture provisions `btree_gist` in its own
cluster before migrations and never drops it separately.
Set `CTR_FIXTURE_TESTS=1` to run the fixture suites locally without a caller database;
`DB_TESTS_REQUIRED=1` also enables them and fails if their binaries are unavailable.

To update the baseline intentionally, use PostgreSQL 16 binaries. After reviewing the
migration and its inverse, generate a candidate explicitly, format it, inspect the diff
(including owners, privileges and function bodies) and independently compare a
schema-only `pg_dump` of the migrated fixture. Never update the baseline automatically
in CI. The Ubuntu 24.04 database job installs PostgreSQL 16 from its package repository; the current
baseline was generated with PostgreSQL 16.15. A minor version update may change
PostgreSQL deparsing and fail the exact comparison. Review the new server version,
independent dump and baseline diff before intentionally regenerating; never rebless
only to silence a failure. The catalog command creates its own supervised cluster and
does not use `DATABASE_URL`:

```bash
pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --print > packages/db/test/fixtures/migration-catalog-pg16.json
pnpm exec prettier --write packages/db/test/fixtures/migration-catalog-pg16.json
pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --check
```

`runMigrations` restores the connection's incoming search path on success or failure;
callers must set their own path for later unqualified queries. Fixture operations
likewise preserve the incoming path. Required extensions must be preinstalled in
`public` or `pg_catalog`; fixture preflight and forward migration share the migration
lock. The extension ownership test installs `hstore` only in its owned cluster.

Up and down use different search paths, so inverse definitions using `SET search_path
FROM CURRENT` must explicitly restore the original setting.
