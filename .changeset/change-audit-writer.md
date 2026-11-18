---
'@ctr/db': minor
---

Add `writeChangeAudit` for append-only configuration, model, connection, override, plan-write and billing change events (actor, `<category>.<operation>` action, scope and optional SHA), and `listTenantAuditEvents` for a row-security-bound, filterable, keyset-paginated per-tenant audit trail.
