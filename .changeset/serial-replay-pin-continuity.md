---
'@ctr/worker': patch
---

Capture pinned selection fields and the admitted event assertion at entry to `runWorkflowSerialReplay` so in-place caller mutations across awaits cannot alter tenant, version, event or recovery reads.
