---
'@ctr/evidence': patch
---

Add an internal offline TestPilot projection (`projectTestpilotExecutionConcentration`) over `TestpilotJointCoverageReport` that attributes complete changed-line coverage depending on a single execution ID, compacts adjacent ranges, separates partial hits and uninstrumented lines, preserves incomplete inventory status, and rejects conflicting execution IDs per test without changing check verdicts or public exports.
