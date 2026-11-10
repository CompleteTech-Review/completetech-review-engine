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

The test-only helper in `test/support/migration-fixture.ts` creates a randomly named
schema and owns its lifetime. It checks the complete migration history and matching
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
validates migration-history table metadata separately while excluding its rows. Shared database
objects and external extension state are outside this fixture comparison.
Both up and down SQL are trusted test input and must not alter objects outside the
fixture schema or database-wide state. The connection can execute schema-qualified or
global DDL; this helper does not contain it or roll it back after a committed forward
migration. The inventory check runs before CI migration tests and rejects unreviewed
up-file checksum changes before executing them, but an intentionally updated baseline
is not a sandbox. Review both migration SQL and baseline changes for external effects.
A separate isolation design is needed to prevent arbitrary global DDL: it must cover
roles, database settings, event triggers and shared objects, define privilege and
transaction boundaries, and handle concurrent sessions and cleanup after failures.
Down statements use the fixture schema and `pg_catalog` as their search path, and
row-security filtering is disabled for the empty-table probes. Required extensions
must already exist outside the fixture schema before applying migrations. Extension
functions are omitted from catalog snapshots; fixture teardown refuses to drop a
schema that owns an extension. Extension SQL and other migration SQL remain trusted
input, not a sandbox.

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

To update the baseline intentionally, use a disposable PostgreSQL 16 database with
`btree_gist` in `public` and the same `ctr` role used by CI. After reviewing the
migration and its inverse, generate a candidate explicitly, format it, inspect the diff
(including owners, privileges and function bodies) and independently compare a
schema-only `pg_dump` of the migrated fixture. Never update the baseline automatically
in CI. The CI service uses the floating `postgres:16-alpine` tag; the current
baseline was generated with PostgreSQL 16.15. A minor image update may change
PostgreSQL deparsing and fail the exact comparison. Review the new server version,
independent dump and baseline diff before intentionally regenerating; never rebless
only to silence a failure. Set `DISPOSABLE_DATABASE_URL` to that database before running:

```bash
DATABASE_URL="$DISPOSABLE_DATABASE_URL" pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --print > packages/db/test/fixtures/migration-catalog-pg16.json
pnpm exec prettier --write packages/db/test/fixtures/migration-catalog-pg16.json
DATABASE_URL="$DISPOSABLE_DATABASE_URL" pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --check
```

`runMigrations` restores the connection's incoming search path on success or failure;
callers must set their own path for later unqualified queries. Fixture operations
likewise preserve the incoming path. Required extensions must be preinstalled in
`public` or `pg_catalog`; fixture preflight and forward migration share the migration
lock, but unrelated sessions can still change shared extensions. The disposable
integration database must not already contain `hstore`, which the ownership test
installs in its generated fixture schema and removes afterward.

Up and down use different search paths, so inverse definitions using `SET search_path
FROM CURRENT` must explicitly restore the original setting.
