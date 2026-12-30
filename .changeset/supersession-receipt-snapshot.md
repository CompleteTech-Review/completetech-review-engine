---
'@ctr/worker': patch
---

Snapshot and validate the four cancellation settlement receipt fields once per row before caching or returning settled reservation results, isolating concurrent callers and ensuring retries revalidate after bad receipts.
