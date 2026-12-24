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

# integration tests; use an owned disposable Postgres database
psql postgres://ctr:ctr@localhost:5432/ctr -v ON_ERROR_STOP=1 \
  -c 'CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public'
DATABASE_URL=postgres://ctr:ctr@localhost:5432/ctr pnpm --filter @ctr/db test
```

The disposable database must have `btree_gist` installed in `public`. CI provisions it
before tests; a fresh local Compose database provisions it at initialization. Existing
local volumes do not rerun initialization scripts. In the caller-provided
`DATABASE_URL` database, the extension is shared and is not owned or removed by
temporary-schema fixtures. A read-only Vitest global preflight checks this namespace
before any parallel test files run. A missing extension or an extension
in another schema fails the run; the preflight never installs, moves or drops it.
If it already exists outside `public`, `CREATE EXTENSION IF NOT EXISTS` does not
move it: recreate the owned disposable database with correct provisioning instead
of altering a shared database.

An earlier unprovisioned run reported SQLSTATE 42704, but its cause remains
unexplained; the namespace/drop mechanism alone does not establish causation.

Migration tests create random schemas, apply the migrations, exercise the unique
and composite foreign-key invariants, verify idempotency and checksum protection,
then drop those schemas. Tests that mutate extension or schema ownership allocate
their own disposable clusters; that DDL never targets the caller-provided database.

## Billing fixtures

`pnpm db:fixtures --target <development|ci> [--schema <name>]` loads synthetic billing
scenarios into an already migrated database. `pnpm seed` runs the loader with `development`
after migrating the local Compose database. CI runs it with `ci`: the first load must insert
rows, and a second run must insert none. Both paths use the same loader
(`src/fixtures/billing-loader.ts`). The scenario definitions are in
`src/fixtures/billing-scenarios.ts`.

The named states hold at the reference instant `FIXTURE_TIMELINE.asOf` (2026-11-10 00:00
UTC). The fixture periods are fixed in time. The five historical scenarios use a
2026-12-01 period boundary. The developer grant runs until 2030-01-01 UTC, exclusive.
Consumers must evaluate entitlements as of an instant.

| Scenario         | Tenant slug                  | State at the reference instant                                                                                                        |
| ---------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `paid`           | `ctr-fixture-paid`           | Active paid plan; one settled and one in-flight reservation                                                                           |
| `free`           | `ctr-fixture-free`           | Active free plan; one settled reservation                                                                                             |
| `trial`          | `ctr-fixture-trial`          | Trialing paid plan, terminal at the trial end (2026-11-15); no subscription is in force after it                                      |
| `pending-change` | `ctr-fixture-pending-change` | Paid plan with status `pending_change`: a scheduled downgrade to free at 2026-12-01; the free successor is `active` from that instant |
| `cancelled`      | `ctr-fixture-cancelled`      | Paid plan cancelled 2026-11-05; entitlements end at the cancellation                                                                  |
| `developer`      | `ctr-fixture-developer`      | Active free plan with an override for 100 local mock reviews and one additional safety unit                                           |

Each tenant has one open, authoritative `disabled` billing channel, a billing account, a
usage-ledger account and a subscription. Only the historical scenarios start with
reservation, event and settlement rows. The plans
`ctr-fixture-free` and `ctr-fixture-paid` are private (`is_public = false`) with zero
prices. Names, limits and balances are synthetic. They are not prices or production
entitlement policy.

Identifiers and timestamps:

- Row identifiers are UUID-shaped, version 8. Each is the first 128 bits of a SHA-256 digest
  over three length-prefixed fields: the domain tag, the namespace and the role name. Distinct
  tuples produce distinct hash inputs, even when a field contains a NUL byte. The version and
  variant bits are fixed by the layout, so an identifier carries 122 digest bits. It is a
  truncated SHA-256 value, not a collision-free identifier, and it is not RFC 4122 version 5,
  which is SHA-1 based. Idempotency keys carry the prefix `ctr-fixture:v3`.
- Reservation `created_at`, usage event `occurred_at` and settlement `settled_at` are all the
  fixture usage instant, 2026-11-03 12:00 UTC. The settlement trigger sets `closed_at` to the
  database clock at load time. The loader does not check `closed_at`. The test suite asserts
  that it is not earlier than `created_at` for the freshly loaded fixture, which holds whenever
  the server clock is past 2026-11-03. That is a property of this generation, not a loader
  invariant.

Targeting. `--target` is required and has no default. It declares the environment the caller
expects. It is validated and echoed, but not stored, and it does not change behaviour.

The loopback and `NODE_ENV` checks run in the CLI (`src/load-billing-fixtures.ts`), before any
connection is opened. `loadBillingFixtures` itself does not check hosts or `NODE_ENV`. It
trusts the Pool it is given, so programmatic callers own their targeting. For the CLI, the
guard mirrors node-postgres 8.23 host resolution for URLs it parses without rewriting:

- A URL that contains a space, or a `%` that is not followed by two hex digits, is refused.
  node-postgres rewrites strings that contain a space, or a `%` followed by a non-hex character
  (or one hex digit and then a non-hex character), before parsing. After that rewrite a query
  name or value can resolve to a different host. The guard fails closed rather than reproducing
  the rewrite. Its refusal is a deliberate superset: a trailing `%` or `%X` is refused too, even
  though the driver does not rewrite it, because such input is not unambiguously parseable.
  Percent-encode the value to make the URL acceptable.
- Only `postgres:` and `postgresql:` URLs are accepted.
- The effective host is, in order: the last `host` query parameter if it is non-empty; the URL
  hostname, percent-decoded, if non-empty; `PGHOST` if set; otherwise `localhost`.
- Each effective host must be exactly `localhost`, `127.0.0.1` or `::1`, or an absolute path
  (a Unix socket directory). A comma-separated list is accepted only if every entry is local.
- `hostaddr` (the last URL parameter value) and `PGHOSTADDR` must also be local. node-postgres
  8.23 ignores both, so this is defense in depth against a driver that honours them, not current
  target resolution.
- `NODE_ENV=production` is refused.
- Refusals never print the URL.
- Accepted socket forms include `postgres:///db?host=/socket/dir` and
  `postgresql://%2Fsocket%2Fdir/db`. Refused forms include `socket:` URLs, libpq key/value
  strings, uppercase `LOCALHOST` and other 127.x addresses. A refusal is never a guess.

The guard checks the address a connection would use. It does not check the identity of the
listener. The seed's fixed URL, `localhost:5432`, is loopback. It reaches the Compose
`postgres` service only if `docker compose up` has bound that port for the service first.
Docker normally refuses a port another process already holds, but whether it does depends on
Docker's port publishing and on the listener's address family. This repository has not verified
that behaviour, and the seed has not been run against a live Docker daemon.

Ownership. The guard covers these tables and no others:

- Configuration: `plans` (matched by code) and `tenants` (matched by slug). Under a fixture
  tenant, `billing_accounts`, `billing_channels`, `subscriptions`, `entitlements` and
  `usage_ledger_accounts` must hold only fixture rows. A nonfixture row there is refused, and
  nothing is written.
- Usage: under a fixture tenant, `usage_reservations`, `usage_events` and `usage_settlements`
  may hold runtime rows. A nonfixture usage row that carries a `ctr-fixture:` key is refused.
- Other tables, such as `organizations` and review runs, are outside the guard. A row there
  under a fixture tenant does not stop a load.

Runtime consumption. Runtime reservations, events and settlements under a fixture tenant are
accepted, so a reseed still succeeds after consumption. Runtime rows are preserved, and no
balance is reset. The loader checks invariants, not exact values, for the mutable state:

- Each owned ledger account's review-unit and monetary balances equal its grant less every
  settlement recorded against that account. Runtime settlements are included, so a runtime
  settlement moves both balances.
- Each owned fixture reservation is `settled` if and only if a settlement row exists. This
  check covers only the fixture's own reservations. Runtime reservations are preserved but not
  individually audited, so a runtime reservation whose status disagrees with its settlement
  does not stop a reseed. A released or expired fixture reservation with no settlement is
  accepted.
- The fixture's own configuration rows, events and settlements must match exactly.

No balance is reset and no runtime row is changed or deleted. A tampered balance, or a status
that disagrees with its settlement, fails the load as drift.

Concurrency and atomicity. The load is one transaction at an explicit `READ COMMITTED`
isolation level, under an advisory lock. Concurrent loaders converge even when the server or
role defaults to `REPEATABLE READ`. Any failure rolls the whole load back, and nothing is
updated or deleted.

Stale fixture versions. Rows written by an earlier fixture version, whose keys do not carry
`ctr-fixture:v3`, are refused with a message that names the reset. The loader does not
delete them. To clear a local database, run `pnpm dev:infra:reset` (this deletes its volumes),
then `pnpm seed`.

The developer tenant's local mock review path checks the seeded entitlement,
subscription, disabled channel and operator-provisioned credential. It reserves one
unit per admitted run. Reseeding preserves these reservations. See the
[developer fixture setup and limits](../../docs/architecture/billing-mode.md#synthetic-fixtures).
The five historical scenarios do not grant review permissions.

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
     ADD CONSTRAINT webhook_deliveries_tenant_app_delivery_key UNIQUE (tenant_id, app_slug, delivery_id);
   ```

2. In the same maintenance window, before the release that ships the file reaches
   the populated environment, apply the concurrent equivalents directly with `psql`
   (autocommit — no explicit transaction, which is the whole point):

   ```sql
   CREATE UNIQUE INDEX CONCURRENTLY webhook_deliveries_tenant_app_delivery_key
     ON webhook_deliveries (tenant_id, app_slug, delivery_id);
   ALTER TABLE webhook_deliveries
     ADD CONSTRAINT webhook_deliveries_tenant_app_delivery_key
     UNIQUE USING INDEX webhook_deliveries_tenant_app_delivery_key;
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

## Change audit log

`audit_events` (migration `0007`) is append-only: a trigger rejects every UPDATE,
DELETE and TRUNCATE, including for the schema owner. Two writers append to it
through the RLS-bound `TenantDatabase`:

- `writeTenantAuthorization` records `authorization.<action>.<outcome>` decisions.
- `writeChangeAudit` records sensitive changes as `<category>.<operation>`, where
  the category is one of `configuration`, `model`, `connection`, `override`,
  `plan_write` or `billing`. Each row carries the actor, the scope (`tenant`,
  `installation` or `repository`), an optional resource, an optional 40-hex SHA
  and a flat map of scalar details. Details must never contain credentials or
  tokens; the writer rejects nested values and long strings. An equal retry with
  the same event id converges; a different payload under that id fails closed.

`listTenantAuditEvents(database, tenantId, query)` reads one tenant's trail newest
first. It filters by category, exact action, actor id or SHA and pages with an
opaque keyset cursor (`nextCursor`, limit 1 to 200). Row security binds the read
to the verified tenant, and a foreign row in the result fails the call closed.

## Durable webhook ingress storage

Migration `0023_durable_webhook_ingress.sql` separates trusted routing metadata from
raw tenant payloads. Configure an installation's `app_namespace` (`review` or
`planner`) and numeric `github_app_id` under the installation table owner or a
migration administrator. `app_slug` alone is historical metadata and does not
establish routing authority. Configured installation identity is unique by tenant,
app namespace and GitHub installation ID; a partial unique key preserves the
previous identity for legacy rows with no configured namespace. An ordinary tenant
runtime credential cannot author or reassign these identity fields, even if it
accidentally receives broad installation DML grants. Changing a legacy
installation's GitHub installation ID, tenant identity or suspended state also
requires the table owner or a superuser; an unconfigured legacy row never becomes
an accepted ingress binding merely because it exists.

`repository_installation_bindings` grants a tenant repository to one installation
per app. Composite foreign keys bind the repository, organization, installation,
tenant, namespace and numeric App ID. This allows the same repository to belong to
both apps without duplicating its tenant identity or changing its legacy primary
installation. Only the binding table owner or a migration administrator may change
these grants. Repository updates to internal ID, tenant, organization, primary
installation, GitHub repository ID, full name or archival state likewise require
the repository table owner or a superuser. This guard covers every repository,
including legacy and currently unbound rows, so binding creation cannot race an
ordinary tenant writer retargeting its external identity. Existing repositories
are not automatically granted to either app.
The inbox writer rechecks this binding and active installation state inside its
checked tenant transaction. Unknown, suspended, bootstrap and tenantless deliveries
remain unaccepted; there is no synthesized tenant or runtime registration bypass.

Use distinct operator-provisioned runtime credentials:

- The tenant credential uses `openTenantDatabase`, retains forced RLS on the new
  binding and outbox tables, and receives no global routing-table grants. Its
  guard rejects access to unscoped base tables in the configured schema, including
  future global tables. Shared unscoped catalogs require their own separately
  reviewed capability; the tenant credential cannot receive broad catalog grants.
- The metadata credential uses `openIngressMetadata` and receives only schema
  `USAGE` plus `SELECT` on `webhook_installation_routes` and
  `webhook_dispatch_routes`. Its guard rejects tenant data access, writes,
  ownership, elevated roles and callable security-definer functions. These tables
  contain only installation routing identity or opaque reference, tenant routing
  identity and due time; neither contains payload bytes or headers.
- Migration and operator credentials remain separate. Migrations create no login,
  password or production grant. Never substitute the migration connection URL for
  either runtime credential.

Revoked-public security-definer trigger functions maintain the two global metadata
projections in the same transaction as their tenant source rows. Runtime callers
cannot invoke those functions directly. Signed payloads resolve through trusted
app configuration and the narrow metadata lookup before the tenant transaction
can access payload-bearing tables.

Delivery uniqueness is app-qualified: `(app_slug, delivery_id)` globally and
`(tenant_id, app_slug, delivery_id)` for tenant-qualified relationships.
Reconciliations carry the app namespace in their foreign key and newly derived
idempotency key; existing persisted keys remain unchanged. Legacy inbox rows retain
an explicit absence of raw bytes and cannot establish an exact duplicate match.
New inbox rows preserve exact raw bytes, digest, bounded operational headers and
verification generation, never the signing secret or signature header.

Each inbox row has one durable outbox reference. Pending work uses database due
times and owner/epoch/expiry fencing; a confirmed queue send becomes `queued` only
through a committed matching-lease update. Failed or uncertain sends remain
retryable, so duplicate opaque queue references are possible. `queued` does not
mean review execution or completion. See
[the joined ingress contract](../../docs/architecture/durable-webhook-ingress.md)
for HTTP composition, recovery and verification limits.

Routine rollback disables ingress acceptance and retains stored data. The test-only
0023 inverse refuses any retained raw delivery or outbox work; a deployed downgrade
requires a separately reviewed drain/export plan. App-qualified identities may
also prevent restoration of the old unqualified uniqueness constraints. Never
edit an applied historical migration or delete deliveries to force a downgrade.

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
all down statements and history updates in one transaction. Each history deletion must
affect exactly one row or the transaction rolls back, and UTF-8 client encoding is reset
before every inverse file. Catalog snapshots omit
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
Set `CTR_FIXTURE_TESTS=1` to run all fixture suites locally without a caller database.
`DB_TESTS_REQUIRED=1` enables the service database tests and their required fixtures.
The owned verification jobs set both flags. The workflow handoff, ledger schema and planner
interview fixtures require `CTR_FIXTURE_TESTS=1` so the service shards avoid repeating them.

To update the baseline intentionally, use PostgreSQL 16 binaries. After reviewing the
migration and its inverse, generate a candidate explicitly, format it, inspect the diff
(including owners, privileges and function bodies) and independently compare a
schema-only `pg_dump` of the migrated fixture. Never update the baseline automatically
in CI. The Ubuntu 24.04 database job installs PostgreSQL 16 from its package repository; the current
baseline was generated with PostgreSQL 16.6. Its 0023 inverse was independently
compared with the preceding 0022 artifact generated on PostgreSQL 16.15. A minor
version update may change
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

## Owned local verification

`pnpm --filter @ctr/db verify:owned` runs the database verification phases from the CI database job
against a private PostgreSQL cluster that the command creates and disposes. It never accepts
a caller `DATABASE_URL`, and it removes inherited `PG*` settings. It needs PostgreSQL 16
server binaries with `btree_gist` (set `CTR_TEST_PG_BINDIR` when `pg_config` is not on
`PATH`), `setpriv` from util-linux, and Linux `/proc`.

After a frozen-lockfile workspace install, build the database package dependencies first,
as CI does. Tests import workspace packages such as `@ctr/queue` through their built
outputs; an install alone does not create those outputs. Rebuild them after changing
their source. This build is a prerequisite outside the seven database phases, not a
replacement for any phase.

```bash
# From the repository root; pnpm runs verify:owned with packages/db as its cwd.
pnpm --filter @ctr/db^... -r build
pnpm --filter @ctr/db verify:owned
```

For example, to use the short `/var/tmp` root with the default retention count and
phase deadline, run `pnpm --filter @ctr/db verify:owned --temp-root /var/tmp --keep-runs 10 --phase-timeout-minutes 15`.
`--archive-dir` accepts an absolute private directory; otherwise the ignored repository
archive below is used. `--temp-root` and `--archive-dir` select directories, not a database
connection. Optional `--shard <index>/<count>` (`2 <= count <= 16`, `1 <= index <= count`)
partitions the Vitest `tests` phase identically to CI's complementary database shards:
shard `1` runs all seven phases with `--shard=1/<count>`, while complementary shards `2..N`
run `inventory` and `tests` with `--shard=<index>/<count>`. Omitting `--shard` runs all
seven phases with the complete unsharded suite. The command provisions its own cluster and
sets the required database flags; do not supply a caller database to satisfy the gate.

The phases run in order, each with `DB_TESTS_REQUIRED=1` and `CTR_FIXTURE_TESTS=1`, and
the first failure stops the run: migration inventory, the full `@ctr/db` test suite (two
workers), the committed catalog check, the idempotency audit, the migration CLI, and the first
and repeated billing fixture loads (which must report inserted rows, then zero rows).
Migrations are applied as committed; no deadline or test guard is relaxed. Each phase has a
deadline, 15 minutes by default, and a phase that reaches it fails as `timeout`. The default is
sized from CI: the whole CI database job is capped at 10 minutes, and its longest step, the full
suite, took about 8 minutes on a hosted runner, so 15 minutes is roughly twice that. On a slower
or busier host, raise it with `--phase-timeout-minutes`.

A successful full-gate claim requires all seven phases, their unmodified suite and
fixture assertions, and confirmed owned-cluster disposal in the same run's evidence.
In CI, the complementary `Owned database verification` (`--shard 1/2`, all seven
phases) and `Owned database verification (shard 2/2)` (`--shard 2/2`, `inventory`
and `tests`) jobs build the declared dependencies, verify shard discovery, and run
this command with PostgreSQL 16. Both are mandatory prerequisites of the required
`Database migrations` fail-closed aggregate, so a setup, phase or cleanup failure
cannot be hidden by the separate migration/operator jobs. Neither job supplies an
external database URL.
The deterministic launcher tests inject a fake cluster to exercise orchestration;
the two optional real-PostgreSQL launcher tests exercise individual lifecycle cases.
Neither is execution of this full gate. A custom diagnostic run that substitutes one
test file for the full suite is also only a diagnostic control. If server binaries,
extensions or runner capacity are unavailable, record the setup failure or missing
execution explicitly and keep #1080's full-gate acceptance open.

Ownership and cleanup:

- The launcher creates `<temp-root>/ctrverify-XXXXXX` and sets it as `TMPDIR` for the cluster
  and every phase, so nested fixture clusters live beneath it too. The temporary root defaults
  to `CTR_DB_VERIFY_TMPDIR`, then the operating system temporary directory.
- The cluster is the existing disposable fixture: its supervisor and watchdog stop the exact
  postmaster they started and remove its `ctrpg-*` root. On success, failure or cancellation
  the launcher closes the cluster, waits up to 15 seconds for every `ctrpg-*` entry at any
  depth under its directory (including the gate's own `ctrvt-*/ctrverify-*/ctrpg-*` layout) to
  disappear, and then removes the directory with its remaining scratch files
  (compile caches). It never deletes a `ctrpg-*` root itself. If one remains, the run fails as
  `cluster-data-not-disposed`, the directory is kept, and its path is recorded in
  `result.json`. A subdirectory it cannot read is treated the same way, since it could hold a
  cluster root.
- Each phase runs as `setpriv --pdeathsig KILL node ...`. Once the signal is installed, the
  kernel kills the direct child if the launcher dies. Before entering the phase, a Node
  preload also checks its direct parent. If the launcher died before signal installation,
  the reparented Node process exits without entering the phase. The launcher assumes a trusted
  local environment, including any Node startup options. On cancellation (SIGINT, SIGTERM,
  SIGHUP) or a deadline, the launcher
  sends SIGTERM to that exact child, then SIGKILL after 10 seconds. It never signals a PID
  number or a process group. If the launcher is killed, fixture supervisors lose their IPC
  owner and their watchdogs dispose their clusters. The leftover `ctrverify-*` directory then
  holds only scratch files after watchdog cleanup. Check that it has no `ctrpg-*` entry before
  removing it. Descendant processes follow their own ownership contracts.
  Cancellation can still change the result through cleanup and marker creation.
  Once the launcher starts committing the result, later signals leave that outcome intact.

Before starting, the launcher records `capacity.json` for the temporary root: filesystem free
bytes, free inodes, and whether `/proc/self/mountinfo` reports a user quota. Group and project
quota flags alone leave the user-quota state unknown. Node cannot read the quota itself, so an
enforced user quota is reported as `enforced-not-measured`; free space is not proof of quota headroom. It
refuses to start with less than 512 MiB or 10,000 inodes free (`filesystem-space-insufficient`,
`filesystem-inodes-insufficient`). The launcher reports allowlisted storage diagnoses from fixture initialization and verification phases.
A failure reported only by the postmaster can still be classified as a generic startup error. Output reporting `EDQUOT`/`Disk quota
exceeded` fails as `user-quota-exhausted`; `ENOSPC`/`No space left on device` fails as
`filesystem-space-exhausted`.

PostgreSQL Unix socket paths are limited to 107 bytes, and the launcher keeps a margin below
that (100 bytes). The deepest owned socket is
`<temp-root>/ctrverify-XXXXXX/ctrvt-XXXXXX/ctrverify-XXXXXX/ctrpg-XXXXXX/socket/.s.PGSQL.5432`
(the gate's own launcher tests create a `ctrvt-*` parent and a nested launcher root), which is
the temporary root plus 81 bytes, so the resolved temporary root must be at most 19 bytes. The
launcher checks this before starting anything. `/tmp` and `/var/tmp` qualify. When `/tmp` is a small or quota-limited tmpfs, choose a
short directory on a larger filesystem you own, for example
`--temp-root /var/tmp` or a private `mkdir -m 700` directory with a short path. This only
changes where test clusters live; production database behavior is unchanged.

Retained evidence goes to `--archive-dir` (default `.artifacts/db-verification` at the
repository root, which is ignored by git). The archive directory must be owned by the current user
and have no group or other permissions. Each run writes a private `run-*` directory with
`capacity.json`, `owned.json` (owned directory and process IDs), one `.json` result and one
`.log` per phase, and `result.json`. No cluster data is archived. Logs are redacted line by
line (generated passwords, the connection URL, any `postgres://` URL, and values of inherited
variables whose names look like secrets and whose values are at least 8 characters, including
each line of a multiline value), stripped
of control characters, and bounded to the first 16 KiB and the last 48 KiB of each phase's
output. Credential matching uses the same control-character normalization as the log. A single line longer than 16 KiB is replaced by `[overlong line dropped]` rather than
cut, so no fragment of a credential that spans the cut is retained. Retention policy: the launcher keeps
the newest `--keep-runs` finalized runs (default 10) by completion time. A run is eligible
only with a private completion marker and an atomically written `result.json`. The launcher
creates the marker after confirming temporary data disposal, commits `result.json`, then prunes
older archives. If the marker or result write fails, prior archives are preserved. A result write
failure preserves the primary failure category and reports incomplete evidence. A pruning failure
emits a warning without changing the committed result. Concurrent completions or timestamps that
sort out of order can leave additional archives until the next finalization. Interrupted runs, legacy
runs and runs with unresolved cleanup stay available for manual review. Remove those archives
only after confirming that their owner has stopped and its retained data has been handled. Put the archive on
a persistent filesystem rather than tmpfs when the evidence must survive a reboot.
