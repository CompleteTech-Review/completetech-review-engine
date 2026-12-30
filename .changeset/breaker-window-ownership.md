---
'@ctr/worker': patch
---

Snapshot provider breaker inputs and store owned primitive sequence values per attempt so reused failure row objects cannot bypass duplicate conflict detection.
