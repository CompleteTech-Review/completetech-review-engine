---
'@ctr/evidence': patch
---

Add an internal `buildTestpilotHunkObservationGaps` projection over `buildTestpilotLineMap` that reports per-hunk, per-test covered lines, explicit zero-hit misses, uninstrumented lines, and omitted files while preserving adjacent hunk boundaries and existing validation and work limits.
