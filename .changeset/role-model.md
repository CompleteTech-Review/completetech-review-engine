---
'@ctr/core': minor
'@ctr/db': patch
---

Add the seven-role §1 catalog, seed it for every tenant (existing and new), and record
role grants and revocations in the append-only audit trail, with optional per-transaction
actor attribution. Grants are immutable (update/truncate rejected), and the role key is
denormalized into the grant so the audit survives deleting the role definition.
