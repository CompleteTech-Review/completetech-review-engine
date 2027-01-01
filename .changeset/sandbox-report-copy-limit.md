---
'@ctr/evidence': patch
---

Check the intrinsic report view byteLength against the captured request limit in the offline sandbox executor before allocating a copy, avoiding large slices on oversized output while preserving invalid_report, ownership across disposal, and cleanup error semantics.
