# HPA scale-up reachability by policy period

`compareHpaScaleStepReachability` in `@ctr/evidence` compares one retained
`autoscaling/v2` HorizontalPodAutoscaler (HPA) across two revisions. It asks
whether each revision permits enough growth to reach a declared replica count
under **sustained demand**. Each period starts with a fresh allowance and uses
the largest increase the selected rule permits.

## Inputs

The caller authorizes and binds `base` and `head` to the intended revisions
and cluster, resolves the workload, and supplies one normalized snapshot per
side. Both must declare `complete: true`. The HPA namespace and name and the
target API version, kind and name must match exactly. Each identifier is
nonblank and at most 253 characters. Each snapshot includes a nonblank source
file of at most 1,024 characters and an optional positive safe integer line.

- One shared `objective` gives `initialReplicas`, `targetReplicas` and `periods`
  (an integer from 0 through 1,000). Step zero is the known starting count.
  It may be zero, and must fit under both replica ceilings. A null or missing
  count is unknown. A target above either ceiling remains a valid question.
- Each snapshot gives `maxReplicas` and the normalized fields from
  `spec.behavior.scaleUp`. Selection must explicitly be `Min`, `Max` or
  `Disabled` and `stabilizationWindowSeconds` must explicitly be zero.
- Each side supplies 1–100 policies. All `periodSeconds` values must be the
  same integer from 1 through 1,800, including across revisions. Even a
  disabled side needs an explicit period for comparison. Replica counts and
  policy values are positive signed 32-bit integers except for the permitted
  zero start. Percentages may exceed 100.

Missing, unsupported, oversized or incomparable inputs produce `inconclusive`
with a reason and no projection. The helper never fills in a controller default.

## Calculation and interpretation

For a current count of `n`, a `Pods` policy permits adding its value and a
`Percent` policy permits adding `ceil(n × value / 100)`. Integer arithmetic
keeps rounding exact. Each step chooses the smallest or largest increment as
specified, then clamps the sum to that revision's `maxReplicas`. Disabled
scaling holds the count fixed. At zero, percentage growth alone adds zero.

The projections give the first step at or above the target (or `null`) and
the count at the deadline. Equality on the last step succeeds. A successful
head is `reachable`. Two misses are `already-unreachable`. Only a base success
and a head miss produce `newly-unreachable` with `firstLimitingStep`, the first
one-based step where the head falls below the base. It records the counts and
the head policy, a binding ceiling or disabled scaling. For equal increments
the witness favors Pods, then the lower value within a type.

For example, start at 2 and require 11 within three periods. Adding 3 Pods
each time permits 5, 8, 11. Lowering the ceiling to 9 permits 5, 8, 9. The
first limiting step is 3. A temporary gap that disappears by the deadline
produces no regression.

The result is internal, offline `model_inferred` evidence. It cannot establish
metric availability, scale-from-zero eligibility, controller timing, rolling
event history, pod readiness or available capacity. No cluster query, sandbox
run, load test or CI observation is implied. The helper has no runtime, UI or
package entry point integration.
