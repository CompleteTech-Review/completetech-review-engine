---
'@ctr/db': patch
---

Add a tenant-scoped PostgreSQL writer for bound delivery observations that accepts exact retries and rejects conflicting evidence without overwriting the original record.
