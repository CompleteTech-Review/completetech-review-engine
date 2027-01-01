---
'@ctr/review': patch
---

Add an offline `autoscaling/v2` HPA direction-disabled comparison helper internal to `@ctr/review` that matches retained HPAs by namespace, name and target, handles `scaleUp` and `scaleDown` independently, distinguishes target changes, missing or invalid behavior, duplicate identities and invalid identities without assuming cluster defaults, and emits deterministically ordered `model_inferred` observations with preserved source locations and review head.
