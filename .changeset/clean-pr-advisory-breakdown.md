---
'@ctr/evaluation': patch
---

Add an internal offline report that breaks down fully clean, run-scoped mapped pull requests into no false positives or block, advisory false positives only, and any false block, composing `cleanPrBlockingRatesReport` and `presetPrFindingRatesReport` over one validated snapshot.
