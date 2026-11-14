---
'@ctr/db': patch
---

Reject current-database and durable schema owners in checked tenant and global audit credentials, including owners that revoked their ordinary CREATE grants. Ownership checks include effective authority through PostgreSQL's implicit database-owner role and run before callbacks or audit writes.
