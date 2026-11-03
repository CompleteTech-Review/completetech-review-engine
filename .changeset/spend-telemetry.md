---
'@ctr/core': minor
'@ctr/review': minor
---

Add deterministic committed/reserved/actual spend snapshots with model and tool
attribution, overage/release totals and operator anomaly detection. `@ctr/review`
records the snapshot as OTel histograms and emits structured `spend.anomaly` logs for
critical and warning conditions.
