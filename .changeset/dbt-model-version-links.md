---
'@ctr/evidence': minor
---

Add an internal offline helper to review version-bound dbt model references across explicitly paired manifests, emitting `model_inferred` observations for pinned removed versions, pinned disabled versions, and unpinned latest-version changes with deterministic diagnostics.
