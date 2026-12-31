---
'@ctr/evidence': patch
---

Add an internal offline helper in `@ctr/evidence` to detect overlapping explicit nonzero `hostPort` declarations among regular containers within rendered `v1`/`Pod` specs, with IPv4 wildcard handling, inconclusive diagnostics for unsupported or ambiguous forms, and `projectHelmRenderInventory` provenance checks.
