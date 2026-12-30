---
'@ctr/worker': patch
---

Preserve sweep counts when a scheduled report mutates its result and fails by
giving the report and fallback callbacks independent snapshots.
