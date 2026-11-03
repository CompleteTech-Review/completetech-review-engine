---
'@ctr/db': minor
---

Persist the finding lifecycle: add `findings.lifecycle_state`, lifecycle from/to columns
and the lifecycle event vocabulary on `resolution_events`, plus a validated trigger that
updates the finding atomically and rejects illegal transitions. Existing status-based
resolution events remain supported.
