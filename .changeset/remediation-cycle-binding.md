---
'@ctr/worker': patch
---

Hold validated remediation run ID, node ID, and cancellation signal privately, pass independent key copies to `withLock` and `list`, and snapshot outcomes and evidence references once before interpreting replayed history or appending new cycles.
