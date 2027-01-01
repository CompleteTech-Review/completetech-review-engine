---
'@ctr/model-registry': patch
---

Add internal offline `compareTierProbeRevisions` helper to compare before and after `buildProbeGapInventory` snapshots by exact model and connection revision, alias, capability, and context threshold while preserving validation failures and keeping raw probe content out of diagnostics.
