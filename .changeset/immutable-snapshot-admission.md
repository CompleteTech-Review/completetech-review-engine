---
'@ctr/db': minor
'@ctr/github-app': minor
'@ctr/worker': minor
---

Join actual GitHub PR metadata and verified text capture to checked tenant database
admission, immutable snapshot provenance and idempotent review runs. Add an
operator caller with optional explicit mock execution and current installation
checks for verified captures. Live App grants and deployed acceptance remain
separate evidence.

Permit snapshot foreign-key validation under the normal non-BYPASSRLS table owner
by holding exclusive DDL locks and restoring forced RLS inside the existing atomic
migration transaction. Preserve policies, constraints and runtime credentials;
verify populated two-tenant round trips and rollback after deliberate DDL failures.

Align snapshot integrity tests with sanitized tenant-facade errors while retaining
native constraint checks through a separately authenticated restricted service
login, positive controls and unchanged-state assertions.
