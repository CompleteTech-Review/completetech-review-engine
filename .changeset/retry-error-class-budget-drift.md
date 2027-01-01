---
'@ctr/evidence': patch
---

Add an internal offline helper to compare remaining retry allowances for matched
error classes across paired policies after partial attempt consumption,
normalizing total-attempt and retry-count conventions and reporting classes that
lose their last remaining retry.
