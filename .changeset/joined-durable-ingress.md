---
'@ctr/api': patch
'@ctr/db': patch
'@ctr/queue': patch
---

Connect signed mapped-installation webhooks to tenant-isolated durable inbox/outbox
persistence and confirmed SQS dispatch, with bounded recovery and truthful acceptance.

Reject database/schema-owner metadata credentials independently of revoked CREATE
ACLs, and index the stored canonical delivery GUID directly under forced tenant
RLS while preserving historical delivery spelling.
