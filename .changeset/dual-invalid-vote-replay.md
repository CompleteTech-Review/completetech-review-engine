---
'@ctr/model-registry': patch
---

Validate captured votes against `agree`, `disagree`, and `abstain` at the branch boundary in `runIndependentDualSmoke`, treating unusable or throwing vote outputs as failed required turns so consensus and finish stay unavailable.
