---
'@ctr/worker': minor
---

Add an optional validated `maxPagesPerListing` page budget to `createOpenPrSweep` so paged installation, repository, and open-head listings stop without issuing an extra read when a reader continues past the limit, preserving already admitted work and marking the sweep incomplete.
