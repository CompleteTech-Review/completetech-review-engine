---
'@ctr/evidence': patch
---

Add an internal offline cache refresh expiry overlap helper that checks periodic refresh schedules against an explicit horizon in seconds, separating cold-start and recurring gaps with model-inferred observations.
