---
'@ctr/evidence': patch
---

Add an internal offline structured-log consumer distinct-keys check that detects when finite allowed field domain changes make previously distinguishable event variants admit a common deduplication key tuple.
