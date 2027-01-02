---
'@ctr/evaluation': patch
---

Reuse `captureMappedInlineCommentsInput` in `presetPrFindingRatesReport` so grouped totals, per-PR finding rows, and unmapped counts derive from one validated plain-data snapshot without re-reading caller-owned collections.
