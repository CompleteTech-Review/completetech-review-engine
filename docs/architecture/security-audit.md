# Unknown-tenant security audit foundation

`security_audit_events` stores only unknown-tenant authorization denials. It has no
production caller yet; this foundation does not implement authorization or complete
#287. Tenant-resolved decisions remain in `audit_events`. Webhook signature rejection
is transport authentication and is not integrated here.

A trusted future caller generates a fresh UUID for each logical decision and reuses it
with the identical safe fields for retries. Verified identity must come from a trusted
identity adapter; unresolved identity stays unresolved. The writer validates a bounded
allowlist, commits on its own connection, and returns only after confirmed commit.
An ambiguous commit can have persisted: retry the same UUID and payload. A conflicting
payload fails. The future authorization caller must fail closed on any audit failure,
and commit denial independently of business rollback; allow auditing and effects need
separate transaction coordination. This writer itself performs no protected operation.

The writer needs INSERT and narrowly restricted SELECT to compare retries. Restrict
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
`synchronous_commit=off` to `on` for its transaction, while preserving other settings.
PostgreSQL `local`, `remote_write`, `on`, and `remote_apply` wait for local WAL flush;
only the latter modes may wait for configured standby acknowledgements. This does not
prove crash survival or override disabled fsync and storage guarantees. See the
[PostgreSQL WAL documentation](https://www.postgresql.org/docs/16/runtime-config-wal.html#GUC-SYNCHRONOUS-COMMIT).
