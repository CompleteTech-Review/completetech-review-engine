---
'@ctr/evidence': patch
---

Add internal `detectDbtSnapshotSourceFanIn` helper to report `model_inferred` potential key-namespace overlap when a retained dbt snapshot with the same undiscriminated unique key newly draws from multiple physical sources with distinct key namespaces.
