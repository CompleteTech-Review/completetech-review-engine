---
'@ctr/worker': patch
---

Capture the selected open-PR sweep readers and enqueue callback once per run, preserving method receivers so mid-run mutations to `ports` cannot mix paged and legacy contracts or switch admission callbacks.
