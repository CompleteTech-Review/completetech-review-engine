---
'@ctr/db': minor
---

Add payment provider events with a unique `(provider, provider_event_id)` key for
idempotent replay handling, and reconciliation records with a unique
`(provider, reconciliation_key)` key and explicit outcomes.
