# Unknown-tenant security audit foundation

`security_audit_events` stores only unknown-tenant authorization denials. The
[API authorization boundary](authorization-boundary.md) calls this writer through
an optional configured audit store, using explicit global-audit credentials
separate from the tenant-service credential. Both authorization URLs are required
together; neither falls back to the migration `DATABASE_URL`. Tenant-resolved
decisions remain in `audit_events` through the checked tenant factory. Webhook
signature rejection is transport authentication and is not integrated here.

The separately configured [GitHub user session server](github-user-sessions.md)
uses this boundary for login/session decisions and scoped repository review
reads. It resolves current membership and live GitHub repository permission;
unresolved actors still use this global writer. The source does not complete
#287: registered live credentials, membership/grant provisioning, coverage of
every sensitive endpoint/command, and deployed role verification remain open.

A trusted caller generates a fresh UUID for each logical decision and reuses it
with the identical safe fields for retries. Verified identity must come from a trusted
identity adapter; unresolved identity stays unresolved. The writer validates a bounded
allowlist, commits on its own connection, and returns only after confirmed commit.
An ambiguous commit can have persisted: retry the same UUID and payload. A conflicting
payload fails. The API authorization caller fails closed on audit failure and commits
denials independently of business rollback; allow auditing and effects need separate
transaction coordination. This writer itself performs no protected operation.

The writer needs INSERT and narrowly restricted SELECT to compare retries. It now
checks the current connection before beginning its write: superuser, BYPASSRLS,
database/schema/table-owner, role-escalating, schema-creating, privileged-function and broader table
credentials are rejected. Ownership is checked independently of ordinary CREATE
grants, including effective ownership through `pg_database_owner`: an owner can
restore revoked privileges and destroy a schema containing tables owned by others.
The current database and durable non-system schemas must remain administrator-owned.
A dedicated audit login receives only INSERT and SELECT
on this global table, separate from tenant-service credentials. Restrict
access to trusted service and authorized security operators; no public audit reader or
new deployment grants are provided. Update, delete and truncate triggers protect normal
access, but owners and superusers can alter or bypass them. There is no RLS claim.
No retention duration or purge capability is introduced; any future privileged retention
workflow needs explicit approval consistent with the existing append-only policy.
Production rollback stops writes, preserves records and repairs forward. Down SQL is for
disposable migration tests only.

The caller must configure its pool with a `connectionTimeoutMillis` from 1 to 2000;
the writer rejects an unbounded pool before acquiring a client. This lets the pool
remove expired waiters rather than retaining them indefinitely. The writer also
limits connection acquisition to two seconds, PostgreSQL lock waits to
1.5 seconds, statements to three seconds, and each client operation to four seconds.
These are engineering defaults, not service availability objectives. A late acquired
client is discarded; a client whose operation times out is destroyed, so a COMMIT
timeout is ambiguous and must be retried with the same event ID. Rollback failures
also discard the connection. The writer uses READ COMMITTED and raises an effective
`synchronous_commit=off` to `local` for its transaction, while preserving other settings.
PostgreSQL `local`, `remote_write`, `on`, and `remote_apply` wait for local WAL flush;
only the latter modes may wait for configured standby acknowledgements. This does not
prove crash survival or override disabled fsync and storage guarantees. See the
[PostgreSQL WAL documentation](https://www.postgresql.org/docs/16/runtime-config-wal.html#GUC-SYNCHRONOUS-COMMIT).

The conservative client-return bound is approximately 38 seconds plus event-loop and
network scheduling: two seconds to acquire, up to eight four-second operations
(role check, BEGIN, two settings, durability setting, INSERT, retry comparison, COMMIT), and at
most one four-second rollback after an error. The SELECT occurs after INSERT; a failed
earlier step skips later steps. This is not a single overall deadline or a production
SLO. Configured `on`, `remote_write`, or `remote_apply` may wait for synchronous
standbys; a COMMIT timeout can leave the server backend waiting for acknowledgement
after the client disconnects. `local` does not wait for a standby.

Unexpected database errors are returned as a fixed unavailable message, except for
fixed lock-timeout and statement-canceled classifications (the latter includes both
statement timeouts and explicit cancellation); driver detail and causes
are not returned. Internal diagnostics require a separate trusted mechanism.

A temporary client error listener protects checked-out connections from unhandled
connection errors. Broken and timed-out clients are discarded, and the listener stays
through asynchronous teardown; healthy clients return to the pool without retaining
it. No process-wide error handler is installed. An explicit PostgreSQL cancellation
and a server statement timeout both use the fixed statement-canceled classification.
