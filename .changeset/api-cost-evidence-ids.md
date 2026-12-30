---
'@ctr/review': patch
---

Require finding IDs, evidence IDs, and non-null `matchedFindingId` links in
APIShield and CostWise CI evidence evaluators to contain at least one
non-whitespace character without trimming or normalizing stored values, while
preserving length bounds and `null` as the explicit unmatched marker.
