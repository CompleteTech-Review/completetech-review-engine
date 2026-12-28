---
'@ctr/worker': patch
'@ctr/review': patch
---

Connect offline model turns and context transforms to graph dispatch with bounded run-local context.
Ignore messages appended while restoring a transcript so the stored copy stays within the message limit.
Preserve inherited output copiers and routers on class-based dispatch requests.
