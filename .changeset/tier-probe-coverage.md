---
'@ctr/model-registry': patch
---

Add internal `evaluateTierProbeCoverage` helper to join versioned tier readback snapshots with exact connection bindings and synthetic probe observations via `checkProbeRequirements`, reporting missing or insufficient evidence by tier, model version, and capability without exposing call identifiers.
