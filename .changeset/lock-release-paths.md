---
'@ctr/evidence': minor
---

Add an internal offline lock-release path checker that compares bounded control-flow snapshots for newly uncovered exits leaving a critical section without releasing or transferring one tracked acquisition identity, emitting deterministic `model_inferred` diagnostics with bounded witness paths and source spans.
