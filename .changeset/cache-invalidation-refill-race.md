---
'@ctr/evidence': patch
---

Add an internal offline cache invalidation refill race review helper that evaluates explicit normalized timelines and declared fill policies for stale refills completing after invalidation, preserving source locations and `model_inferred` status.
