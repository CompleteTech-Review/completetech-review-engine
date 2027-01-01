---
'@ctr/evaluation': patch
---

Add an internal offline `baselinePrMeasurementBias` companion to `baselineCostEvidenceReport` that partitions mapped repository and pull-request pairs into fully measured, partially measured, and unmeasured sets alongside unmapped cases, pooling precision counts and reconciling totals to the original report.
