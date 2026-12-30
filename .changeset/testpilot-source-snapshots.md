---
'@ctr/worker': patch
---

TestPilot now validates and snapshots each check or coverage source as soon as that source resolves. A later mutation cannot change admitted check rows or coverage test IDs and line ranges while the sibling read is pending, and each source keeps its independent unavailable, binding mismatch, or invalid data result.
