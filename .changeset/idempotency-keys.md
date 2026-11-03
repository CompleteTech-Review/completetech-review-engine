---
'@ctr/core': minor
---

Add the shared idempotency-key library. Keys are derived deterministically from tenant,
run, delivery and source SHA, with strict input validation, a version prefix and tests
covering collisions, field changes and malformed inputs.
