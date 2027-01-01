---
'@ctr/evidence': patch
---

Add an internal uncovered-line agreement helper in `@ctr/evidence` that partitions uncovered changed ranges from `buildTestpilotLineMap` by exact zero-hit, absent-file and uninstrumented test IDs under the `model_inferred` ceiling.
