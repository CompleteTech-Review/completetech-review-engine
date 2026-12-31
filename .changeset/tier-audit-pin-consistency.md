---
'@ctr/model-registry': patch
---

Enforce immutable mapping and pool revision consistency globally across both snapshots in `projectTierReadbackAuditDiff`, rejecting cross-tier mapping reuse, swapped mapping IDs, and shared pool revisions with differing ordered member data using generic error messages.
