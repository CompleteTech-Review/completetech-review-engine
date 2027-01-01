---
'@ctr/model-registry': patch
---

Add internal offline `buildProbeGapRevisionDelta` helper to compare two same-tenant `buildProbeGapInventory` snapshots across model or connection revisions, distinguishing regressions, recoveries, persistent gaps, and added or removed requirements without crediting removed checks as recovered.
