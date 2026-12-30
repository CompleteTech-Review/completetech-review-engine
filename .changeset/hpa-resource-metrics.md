---
'@ctr/review': patch
---

Add an offline `autoscaling/v2` Resource metrics assessment bound to review head, source file, and metric index with `model_inferred` observations. Validate resource names, positive integer `averageUtilization` targets (allowing values above 100), consistent target type and value fields, and canonical quantity syntax while keeping unsupported metric kinds, missing inventories, and unresolved quantities as `unknown`.
