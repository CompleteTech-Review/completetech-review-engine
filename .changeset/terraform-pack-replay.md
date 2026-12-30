---
'@ctr/evidence': patch
---

Add an internal offline TFLint SARIF tool-pack replay composition that passes a trusted pinned request through `runToolPackReport`, captures ingestion bytes and provenance, and projects deterministic `static_tool` observations with `projectTerraformLintEvidence` only after successful ingestion.
