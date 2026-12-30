---
'@ctr/evidence': patch
---

Add an offline Helm duplicate resource detector on top of `projectHelmRenderInventory` that groups duplicate declarations by explicit identity, preserves validation diagnostics, marks incomplete or failed renders inconclusive, and caps output at `static_tool`.
