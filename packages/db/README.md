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

The test suite creates a random schema, applies the migrations, exercises the unique
and composite foreign-key invariants, verifies idempotency and checksum protection,
then drops the schema. It never touches another schema.

## Adding a migration

1. Add the next `NNNN_name.sql` file. Never edit an applied file.
2. Keep the schema additive and backward compatible; a destructive change needs an
   approved rollout plan.
3. Add or update the integration test for the invariant you introduced.
4. Run the migration and tests against a real Postgres before opening the PR.
