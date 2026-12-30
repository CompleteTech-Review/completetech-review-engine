---
'@ctr/worker': patch
---

Add a pure provider breaker decision over a caller supplied window of scoped,
confirmed failures, preserving existing retry and terminal classifications.
