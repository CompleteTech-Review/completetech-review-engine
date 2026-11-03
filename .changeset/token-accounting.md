---
'@ctr/db': minor
---

Add per-invocation token, cache and cost accounting. Each model invocation writes one
ledger usage event under its reservation, including the provider, model and token
counts needed for settlement and cost reporting.
