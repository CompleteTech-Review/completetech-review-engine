---
'@ctr/evidence': patch
---

Add an internal offline TestPilot comparison (`compareTestpilotTestPairOverlap`) in `@ctr/evidence` that builds on `buildTestpilotTestFootprint` to compare two explicitly selected tests across the same changed lines via sorted range intersection, keeping shared hits, explicit misses, uninstrumented regions and absent reports strictly distinct while preserving `model_inferred`, `executionClaimed: false` and `omissionRecommended: false`.
