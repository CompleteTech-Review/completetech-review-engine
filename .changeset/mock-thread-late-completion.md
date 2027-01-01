---
'@ctr/review': patch
---

Enforce the individual mock stage deadline with a monotonic clock (`performance.now()`) before releasing results after worker termination, preventing late completions from publishing when the event loop delays the timeout callback.
