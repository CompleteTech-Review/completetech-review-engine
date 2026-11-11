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
