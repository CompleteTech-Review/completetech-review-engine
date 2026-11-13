---
'@ctr/api': minor
'@ctr/db': minor
'@ctr/config': minor
---

Add a deny-by-default API route boundary and typed durable tenant authorization decisions. Protected handlers require a trusted resolver, matching tenant grant and confirmed audit write; identity and role-policy integration remain pending.

Tenant decisions use the checked RLS transaction factory. Global denials use a separate narrow credential and fixed schema; paired authorization URLs never fall back to migration DATABASE_URL.
