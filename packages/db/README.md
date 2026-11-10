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

## Billing fixtures

`pnpm db:fixtures --target <development|ci> [--schema <name>]` loads synthetic billing
scenarios into an already migrated database. `pnpm seed` runs it with `development`
after migrating the local Compose database; CI runs it with `ci` and then runs it again to
confirm that a re-run changes nothing. Both paths use the same loader
(`src/fixtures/billing-loader.ts`), and the scenario definitions live in
`src/fixtures/billing-scenarios.ts`.

| Scenario         | Tenant slug                  | What it exercises                                                    |
| ---------------- | ---------------------------- | -------------------------------------------------------------------- |
| `paid`           | `ctr-fixture-paid`           | Active paid plan; settled usage plus one in-flight reservation       |
| `free`           | `ctr-fixture-free`           | Active free plan; settled usage                                      |
| `trial`          | `ctr-fixture-trial`          | Trialing paid plan whose entitlements end at the trial end           |
| `pending-change` | `ctr-fixture-pending-change` | Active free plan with a paid plan pending from the next period       |
| `cancelled`      | `ctr-fixture-cancelled`      | Paid plan cancelled mid-period; entitlements end at the cancellation |

Each tenant has one open, authoritative `disabled` billing channel, a billing account, a
usage-ledger account, and reservation, event and settlement rows. Plans are
`ctr-fixture-free` and `ctr-fixture-paid`, both private (`is_public = false`) with a zero
price placeholder. Names, limits and balances are synthetic. They are not prices or
production entitlement policy.

Targeting and safety:

- `--target` is required. It records which environment the caller intends and has no
  default. A missing or unknown value fails before any connection is opened.
- The connection must be loopback: `localhost`, `127.0.0.1` or `::1`, or a Unix socket
  path. The host can also come from `host`, `hostaddr`, `PGHOST` or `PGHOSTADDR`, and
  every source is checked. The loader refuses when `NODE_ENV` is `production`. The
  diagnostics never print the connection string.
- Every row has a deterministic, UUID-shaped identifier: a SHA-256 digest of the fixture
  namespace and the row's role, laid out as RFC 9562 version 8. It is not an RFC 4122
  version 5 UUID. Every natural key carries the `ctr-fixture` prefix or the
  `ctr-fixture:v2` idempotency-key prefix.
- The whole load runs in one transaction under an advisory lock. Before any write, the
  loader refuses if a nonfixture row holds a fixture slug or plan code, or if a
  nonfixture row sits under a fixture tenant. After the writes, each owned row must match
  its definition. Any failure rolls the whole load back.
- Nothing is updated or deleted. A re-run inserts nothing and reports `already present`.
  Drifted fixture data fails the load and is left as it is. To reset the local database,
  use `pnpm dev:infra:reset`, which deletes the volumes. A local database loaded before
  the `v2` identifier change holds `v1` rows under the same slugs, so the loader refuses it
  as nonfixture data until it is reset this way.
- Usage events and settlements are append-only in the schema, so the loader has no
  cleanup path, and it does not need one.

Not covered: the review runtime does not read `entitlements`, `subscriptions` or the
usage ledger yet, so these fixtures do not change review behaviour. They prepare data
for the work that will consume them.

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
relations, columns, constraints, indexes, functions and triggers; additional catalog
object kinds need explicit coverage before using a snapshot as a complete drift gate.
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
