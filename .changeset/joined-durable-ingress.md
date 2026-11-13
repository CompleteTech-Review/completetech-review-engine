---
'@ctr/api': patch
'@ctr/db': patch
'@ctr/queue': patch
---

Connect signed mapped-installation webhooks to tenant-isolated durable inbox/outbox
persistence and confirmed SQS dispatch, with bounded recovery and truthful acceptance.
