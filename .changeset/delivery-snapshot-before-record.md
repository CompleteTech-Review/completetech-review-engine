---
'@ctr/worker': patch
---

Snapshot the approved delivery fields for each bounded app listing before writing to the status sink. This preserves the listed statuses and unsuccessful counts if the source list changes while a sink call is pending, including when a write fails.
