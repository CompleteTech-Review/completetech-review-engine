---
'@ctr/evidence': patch
---

Add an internal per-test changed-code footprint helper in `@ctr/evidence` that inverts `buildTestpilotLineMap` into merged per-test covered ranges while preserving uncovered, uninstrumented and absent file status.
