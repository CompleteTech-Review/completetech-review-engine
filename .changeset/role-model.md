---
'@ctr/core': minor
'@ctr/db': patch
---

Add the seven-role §1 catalog, seed it for every tenant (existing and new), and record
role grants and revocations in the append-only audit trail, with optional per-transaction
actor attribution.
