# Offline HPA Object metric target assessment

`assessHpaObjectMetricTargets` reviews caller-parsed `autoscaling/v2`
HorizontalPodAutoscaler manifests. Inputs are bound to the caller's reviewed
head and retain the manifest file, optional line, and metric index. The helper
inspects at most 100 metric entries per manifest.

Only Object metric entries are interpreted. Other metric kinds are left to the
corresponding metric checks. An Object entry must contain a describedObject
with nonempty `apiVersion`, `kind`, and `name`, a nonempty `metric.name`, and a
target. `Value` requires a positive `value` quantity; `AverageValue` requires a
positive `averageValue` quantity. Setting the other quantity field is an
inconsistent target. Missing structure and clearly nonpositive quantities are
reported as invalid. Quantity syntax this offline check cannot resolve is
reported as unknown. More than 100 entries emits `metrics-limit-exceeded` and
the remaining entries are not inspected.

Every observation is `model_inferred`. This helper does not parse YAML,
authenticate caller-supplied data, query Kubernetes, or validate the cluster's
object existence, metric availability, or scaling behavior. Connecting its
observations to a specialist run remains integration work.
