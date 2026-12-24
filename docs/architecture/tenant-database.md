# Tenant database connections

Migration `0022` enables and forces row-level security on the tenant root and
every table with `tenant_id`. It deliberately creates no login or password.
[ADR-0010](../adr/0010-enforced-tenant-database-sessions.md) records the service
boundary and replaces the earlier proposal.

## Credential separation

Operators must provision distinct migration, tenant-service and global-audit
credentials through the approved secret manager. A superuser, `BYPASSRLS` role,
database/schema/table owner, or a login with role memberships is not a tenant-service
credential. The factory rejects them, along with schema creation, protected-table
truncate/trigger privileges, unsafe callable security-definer functions, accessible views/materialized views/foreign
tables, and access to any application global base table outside the protected
tenant-table set, including the security audit and ingress metadata stores. Views can execute with their
owner’s privileges; they are denied instead of assuming their row policies match.
These checks include grants on individual columns, not only table-wide grants.
Ownership is checked independently of ordinary CREATE grants: revoking CREATE from
an owner does not remove its power to restore privileges or destroy owned objects.
The current database and durable non-system schemas must be administrator-owned.
Effective ownership also covers the implicit `pg_database_owner` role; temporary
schemas remain available for transaction-local scratch data and are reset on reuse.
Tenant credentials may access application base tables only in the configured
schema. Any table or column grant on a non-system base table in another schema
is rejected, including tables without a recognizable tenant column and separate
global audit tables. PostgreSQL catalog access is not restricted by this check.

An administrator can provision a tenant role with these attributes, using its
deployment-specific authentication mechanism rather than embedding a password:

```sql
CREATE ROLE ctr_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE
  NOREPLICATION NOINHERIT;
GRANT CONNECT ON DATABASE ctr TO ctr_app;
GRANT USAGE ON SCHEMA public TO ctr_app;
```

Grant `SELECT, INSERT, UPDATE, DELETE` only on the tenant tables. Global catalog
access, including plan catalogs, requires a separate explicitly reviewed capability;
the tenant credential rejects those table and column grants even within the same schema. Do not use `GRANT ALL` or a blanket grant
over all tables. In particular, `TRUNCATE` is not governed by row policies.
Future table grants need the same review as their policy. RLS does not make a
PostgreSQL superuser safe, prevent administrators altering policies, or authorize
an arbitrary client to choose a tenant.

The [decision vote reader](finding-provenance.md) uses its own restricted login.
Its fixed query joins the assigned specialist to four columns in the local
`agent_manifests` catalog. Only this internal connection mode permits column
`SELECT` on `id`, `key`, `version` and `checksum`. It rejects table-wide
catalog grants, additional catalog columns, data modification privileges and
reads from tenant tables outside `review_runs`, `review_run_agents` and
`finding_votes`. The ordinary tenant factory rejects this login. Only the
disposable test provisions grants. Production provisioning remains separate.

The global denial writer requires a separate login with `USAGE` on the schema
and only `SELECT, INSERT` on `security_audit_events`. It rejects superuser,
bypass, owner, role-escalating, schema-creating and broader data-access
credentials before writing. No tenant UUID is invented for global denials.
Its append-only triggers remain in addition to the missing mutation grants.
Unassigned payment rows remain inaccessible to tenant connections; no ingestion
privilege is implicitly created by this migration.

## Trusted server use

Application modules import the data package, not `pg`. The checked factory owns
the pool and returns a query facade only for the callback lifetime:

```ts
const database = openTenantDatabase({ connectionString: serviceDatabaseUrl });
const rows = await database.transaction(verifiedTenantId, async (queries) => {
  return (await queries.query('SELECT id FROM organizations')).rows;
});
```

`verifiedTenantId` must come from server authorization, not request input. SQL
text is trusted server code; values should be parameters. Do not issue
transaction-control, role, tenant-setting or search-path statements from the
callback. This API does not claim to defend against deliberately malicious
trusted application code changing its own PostgreSQL setting.

The factory validates role and policy coverage at checkout, sets the tenant with
transaction-local `set_config`, and uses a fixed search path with `pg_temp`
explicitly last. It clears pooled session state before and after each successful
transaction. A failure, cancellation, timeout or unsafe credential discards the
connection. A retained facade rejects after its callback completes.

Connection acquisition is bounded to two seconds. The default transaction
deadline is ten seconds and server statement timeout is four seconds; a caller
may select a transaction deadline from 100 ms to 60 seconds. A failed or lost
COMMIT response is ambiguous, so logical writes still require idempotency keys.
PostgreSQL can answer `ROLLBACK` to `COMMIT` when callback code catches a SQL error
without repairing its transaction. The factory rejects that response instead of
returning the callback's success value. Connection-acquisition failures are also
reported with the fixed database error, without driver diagnostics or credentials.
Cancellation prevents further use of the query facade; it does not cancel
arbitrary external side effects performed by callback code.

The API optionally constructs the authorization audit store when both explicit
`AUTHORIZATION_TENANT_DATABASE_URL` and `AUTHORIZATION_SECURITY_DATABASE_URL` are
configured. Tenant decisions use this checked factory; unresolved denials use
separate global-audit credentials. Neither connection falls back to the migration
`DATABASE_URL`. See [the authorization boundary](authorization-boundary.md) for
the configured caller, fixed schema and fail-closed behavior.

The optional [GitHub user session server](github-user-sessions.md) uses a checked tenant credential for encrypted session state and read-only membership, binding and review metadata, with separate tenant and global audit credentials. The configured mapped-installation webhook caller uses the checked tenant boundary and a separate read-only ingress metadata capability; see the [durable ingress contract](durable-webhook-ingress.md). Live OAuth credentials, restricted deployment grants, and coverage of every sensitive endpoint and command still require provisioning and verification.

## Verification and rollout

Run the database suite on disposable PostgreSQL 16 with `DB_TESTS_REQUIRED=1` and
the owned-fixture binary path. The tenant suite verifies actual restricted
logins, both tenant directions, writes and composite references, owner FORCE,
missing/malformed tenant state, future-table detection, unsafe credentials,
temporary-object shadowing, retained query rejection, pooled reuse and aborts.

Catalog fixtures include the policy definitions and FORCE flags. Historical
migration checksums are unchanged. Before deploying, provision and test the
restricted credentials, then deploy callers using transaction-local context.
Do not deploy services with the migration URL. Reverting policy enforcement is
a security downgrade; repair forward while retaining isolation.

## Due-route discovery fairness

Background discovery traverses the `(due_at, reference_id)` index with an exact
PostgreSQL timestamp cursor. Each traversal fixes its upper due-time boundary at
its first discovery statement. Newer due times wait for the next traversal, so a
continuous stream of normal new work cannot indefinitely postpone revisiting an
older locked or failing route. Targeted HTTP claims do not change this cursor.
The tenant transaction rechecks current due and lease state before claiming.

Eventual revisiting assumes polls continue and each traversal encounters only a
finite number of distinct keys at or before its fixed boundary. Normal new rows
and retries use current or future database timestamps, assuming finitely many
in-flight transactions with timestamps at or before the boundary; an unbounded stream of
backdated inserts or repeated changes that move rows forward within the boundary
can prevent a traversal from ending. The boundary gives no fixed latency under a
large backlog, and claim failures are reported as unavailable, never as queued.
