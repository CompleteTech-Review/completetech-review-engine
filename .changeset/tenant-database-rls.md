---
'@ctr/db': minor
---

Enforce transaction-scoped tenant row security and reject privileged service database credentials. The tenant session factory owns its pool, prevents context reuse, and checks policy coverage. Global security audit credentials remain separate from tenant data access.
