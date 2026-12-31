---
'@ctr/model-registry': patch
---

Add internal offline `buildProbeGapInventory` helper to group unsatisfied `validateProbeRequirementBatch` checks by exact model and connection revision while preserving per-alias context limits and the authoritative validation result.
