---
'@ctr/evidence': patch
---

Add an internal TestPilot shard coverage confidence helper in `@ctr/evidence` that consumes `composeTestpilotReportShards` to distinguish changed lines covered solely by incomplete tests from lines covered by at least one fully reported test, keeping all evidence `model_inferred`.
