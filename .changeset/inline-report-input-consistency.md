---
'@ctr/evaluation': patch
---

Snapshot `evaluations` and `mappings` once as bounded plain data with per-entry validation in `mappedInlineCommentsReport` before grouping, preventing inconsistent reads across repeated traversals.
