# Offline HPA External metric target checks

`assessHpaExternalMetricTargets` is an internal, deterministic helper in
`@ctr/review`. It inspects already decoded `autoscaling/v2`
`HorizontalPodAutoscaler` manifests and checks the shape of each `External`
metric target. Other metric types, including `Resource`, are ignored.

## Input and binding

The caller supplies a 40-character lowercase hexadecimal `headSha` and up to
100 changes. A change contains a nonempty repository file path of at most 1,024
characters, an optional positive safe integer line, and a decoded manifest. Each
HPA must have nonempty `metadata.namespace` and `metadata.name`; its `spec.metrics`
array is inspected up to 100 entries. Missing or unavailable manifest data is
skipped without inventing observations. An oversized metrics array is rejected.

Each diagnostic includes the supplied head, source location, HPA namespace and
resource name, and zero-based metric index. The metric name is included when it
is nonempty. Thus repeated metric names and selectors remain distinct by index;
selectors are not evaluated or interpreted.

## Checked fields

- `external.metric.name` must be a nonempty string.
- `external.target.type` must be `Value` or `AverageValue`.
- `Value` requires `target.value`; `AverageValue` requires
  `target.averageValue`. A field supplied for the other type is diagnosed, and
  supplying both quantities is a conflict.
- Quantities support a positive plain decimal, optionally followed by a decimal
  SI suffix: `n`, `u`, `m`, `k`, `K`, `M`, `G`, `T`, `P` or `E`. Fractional
  decimals are accepted. Binary suffixes and exponent notation are reported as
  unsupported because this helper deliberately implements only this subset.

Diagnostics have stable iteration order: input change order, then metric index,
then metric name, target type, and quantity checks. Every diagnostic is capped at
`model_inferred`.

## Evidence limits

This helper does not parse YAML, authenticate input provenance, inspect metric
availability, query a cluster, evaluate selectors, or recommend scaling changes.
It establishes only whether the supplied decoded External metric target fields
fit the documented subset. A clean result does not establish deployability or
runtime scaling behavior.
