---
'@ctr/db': minor
---

Persist the finding lifecycle: add `findings.lifecycle_state`, lifecycle from/to columns
and the lifecycle event vocabulary on `resolution_events`. Backfill one detected event
per existing finding, enforce one detected event per finding, validate chronology and
legal transitions in a trigger, and update the finding atomically. Existing status-based
resolution events remain supported.
