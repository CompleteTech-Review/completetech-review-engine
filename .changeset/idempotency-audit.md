---
'@ctr/db': patch
---

Add persisted idempotency keys for the remaining state-changing write paths (`0019`) and
replace the migration-text audit with a final-schema lint. The audit test creates a fresh
schema, applies every migration, and verifies table coverage, unique/exclusion keys for
idempotency-key/natural-key/singleton paths, append-only mutation triggers, and key
columns. Add the root `idempotency:audit` command and run it in the database CI job.
