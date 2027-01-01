# Tenant audit export field contract

During each page read in the server-only [`exportTenantAudit`](audit-export.md) seam,
every projected field is validated at runtime against the existing
`TenantAuditRecord` read contract before the page is accepted:

- Each row, `actor`, and `resource` must be a non-null, non-array object.
- `id`, `actor.id`, `action`, and `scope` must be strings.
- `actor.type` must be `'user'`, `'github_app'`, or `'system'`.
- `actor.login`, `resource.type`, `resource.id`, `headSha`, and `requestId` must be
  strings or `null`.
- `tenantId` must match the verified caller context, `occurredAt` must be a valid
  UTC millisecond ISO timestamp, and `id` must be unique across the export.

No new identifier format constraints are imposed on opaque read values. Raw
`details` remain unread. Each projected property and nested object is read once
during [row capture](audit-export-row-consistency.md).

Validation runs over the entire fetched page before applying the `[from, to)`
interval, [optional filters](audit-export-filters.md), or output truncation. A
malformed matching row, filtered row, or row after an excess match returns
`unavailable` with no earlier events. Scan limits, output limits, reader ordering,
and [duplicate-ID detection](audit-export-event-identity.md) are unchanged.

This change adds no route, disclosure, permission, or database privilege. Live
administrator export and disclosure scope remain subject to owner approval.
