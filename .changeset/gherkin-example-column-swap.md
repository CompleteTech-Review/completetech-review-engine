---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper (`analyzeGherkinExampleColumnSwaps`) that builds on `analyzeGherkinExampleBindings` with explicit outline, block, and row correspondences to detect consistent placeholder column value exchanges across revisions without exposing cell contents, while distinguishing harmless header reordering, repeated ambiguous values, binding-blocked blocks, and incomplete mappings. All outputs remain capped at `model_inferred`.
