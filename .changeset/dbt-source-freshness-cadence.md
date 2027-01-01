---
'@ctr/evidence': patch
---

Add `compareDbtSourceFreshnessCadence` to detect retained dbt sources whose warning interval is skipped between scheduled observations on a bounded timeline, distinguishing schedule changes from threshold changes with `model_inferred` evidence.
