---
'@ctr/model-registry': patch
---

Ensure repeated versioned tier mapping pins in a single `validateTierReadback` call have consistent tier, pool, and source scope metadata, and reuse a call-scoped frozen member list for each revision while continuing to validate independence separately per voting group.
