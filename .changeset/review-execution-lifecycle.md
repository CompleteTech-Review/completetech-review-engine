---
'@ctr/core': patch
'@ctr/db': patch
'@ctr/worker': patch
---

Apply the shared review lifecycle to persisted mock execution and replay. Reject premature decisions and inconsistent terminal receipts before a worker can overwrite them.

Return an inconclusive result for a verified incomplete receipt in the queue worker so Temporal does not retry a finished review.
