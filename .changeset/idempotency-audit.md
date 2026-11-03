---
'@ctr/db': patch
---

Add a machine-readable idempotency audit for every migrated table, classify natural,
derived, append-only and singleton write paths, document the keys, and add a CI lint that
fails when a table is unclassified or an idempotency-key/natural-key claim no longer matches
the schema.
