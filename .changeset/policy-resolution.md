---
'@ctr/core': minor
'@ctr/review': minor
---

Add deterministic six-scope policy resolution (platform, organization, repository,
workflow, agent, request), record the resolved values, layer versions and per-field
provenance on every mock review run, and include the policy snapshot in the dry-run
payload.
