---
'@ctr/db': minor
---

Add an append-only unknown-tenant security denial storage foundation and typed writer.

Bound audit writes and upgrade asynchronous commits to local WAL flush while preserving configured synchronous replication settings.

Handle checked-out client failures safely and report PostgreSQL query cancellation accurately.
