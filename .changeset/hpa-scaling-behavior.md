---
'@ctr/review': patch
---

Add an offline `autoscaling/v2` HPA scaling behavior helper internal to `@ctr/review` that checks explicit `scaleUp` and `scaleDown` rules against documented Kubernetes bounds without inventing defaults for omitted optional fields, preserving head and file coordinates with `model_inferred` observations.
