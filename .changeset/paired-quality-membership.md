---
'@ctr/evaluation': patch
---

Replace the nested mapping scan in `presetPairedQualityShift` with one shared membership index keyed by run, normalized repository, and pull request number, and snapshot inputs once before validation and pairing.
