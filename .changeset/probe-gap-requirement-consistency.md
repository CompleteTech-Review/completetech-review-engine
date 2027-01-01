---
'@ctr/model-registry': patch
---

Share a single validated snapshot between `validateProbeRequirementBatch` and `buildProbeGapInventory` via an internal `evaluateProbeRequirementBatch` helper so reported per-alias context thresholds always match what validation checked.
