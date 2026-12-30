---
'@ctr/review': patch
---

Add a reusable offline paginated history reader for `readBoundResultHistory` that enforces binding and inventory revision consistency, bounded opaque cursor progress, explicit terminal completion, per-page snapshotting, duplicate identity rejection, and mid-read head checks.
