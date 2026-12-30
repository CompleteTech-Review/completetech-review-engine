---
'@ctr/worker': patch
---

Isolate bad inventory rows in the paged open-PR sweep readers before yielding so healthy siblings and valid continuations still proceed.
