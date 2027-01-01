---
'@ctr/evidence': patch
---

Add a bounded internal helper in `@ctr/evidence` to compare effective one-period scale-up allowances for retained `autoscaling/v2` HPAs across revisions, distinguishing `maxReplicas` clamping from policy-driven reductions under an explicit no-recent-scale-events assumption.
