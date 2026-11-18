---
'@ctr/core': minor
'@ctr/db': minor
'@ctr/worker': patch
---

Classify each changed file into one or more `ctr-areas-v1` changed areas and record one immutable, tenant-scoped classification per review run (migration 0047), derived from the run's own commit snapshot. The taxonomy is a replacement-contract derivation, not imported Spec v1.2 §7.
