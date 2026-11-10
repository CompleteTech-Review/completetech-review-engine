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
migration history and normalize the generated schema name. The comparison covers
relations, columns, constraints, indexes, functions and triggers. Column snapshots
include order, identity, generated status and collation; constraints include validation
and deferrability, and triggers include enabled state. Additional catalog object kinds
and properties need coverage before using a snapshot as a complete drift gate.
Down SQL is trusted test input and must not alter shared or database-wide objects.
Down statements use the fixture schema and `pg_catalog` as their search path, and
row-security filtering is disabled for the empty-table probes. Required extensions
must already exist outside the fixture schema before applying migrations. Extension
functions are omitted from catalog snapshots; fixture teardown refuses to drop a
schema that owns an extension. Extension SQL and other migration SQL remain trusted
input, not a sandbox.

This is infrastructure for CI fixtures, not a production rollback command. All current migrations have test-only inverses. CI round-trips the actual migration
directory and each discovered prefix, including comparisons after reversing each
individual migration. CI also requires a one-to-one match between forward files and
inverse filenames. There is no committed complete catalog baseline yet, so the
drift CI gate remains outstanding.
Production remains forward-only: repair deployed schemas with a new migration.

`runMigrations` restores the connection's incoming search path on success or failure;
callers must set their own path for later unqualified queries. Fixture operations
likewise preserve the incoming path. Required extensions must be preinstalled in
`public` or `pg_catalog`; fixture preflight and forward migration share the migration
lock, but unrelated sessions can still change shared extensions. The disposable
integration database must not already contain `hstore`, which the ownership test
installs in its generated fixture schema and removes afterward.

Catalog snapshots omit aggregates as well as extension members. Up and down use
different search paths, so inverse definitions using `SET search_path FROM CURRENT`
must explicitly restore the original setting. The catalog is not yet a complete
schema representation or a committed drift baseline.
