---
'@ctr/api': patch
---

Restrict `capturePolicySnapshot` required gate validation to the shared `budget`, `consensus`, and `human` gate set so non-gate node types leave mandatory gate policy unavailable without partial diagnostics.
