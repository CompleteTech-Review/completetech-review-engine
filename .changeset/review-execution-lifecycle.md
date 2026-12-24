---
'@ctr/core': patch
'@ctr/db': patch
---

Apply the shared review lifecycle to persisted mock execution and replay. Reject premature decisions and inconsistent terminal receipts before a worker can overwrite them.
