---
'@ctr/api': patch
---

Validate projected `TenantAuditRecord` fields at runtime in `exportTenantAudit` before accepting a reader page, returning `unavailable` without earlier events when any row on the page is malformed.
