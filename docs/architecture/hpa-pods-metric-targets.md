# Offline HPA Pods metric target assessment

`assessHpaPodsMetricTargets` inspects already decoded `autoscaling/v2`
`HorizontalPodAutoscaler` manifests. It examines each entry in `spec.metrics` whose
type is `Pods`, leaving `Resource`, `ContainerResource`, and other metric kinds
alone. The original metric array index, file, optional line, and review head are
kept on each `model_inferred` observation.

A Pods entry must have a nonempty `pods.metric.name` and a target with
`type: AverageValue`. Missing or invalid identity, a target type other than
`AverageValue`, a missing quantity, and an explicitly nonpositive quantity have
distinct outcomes. The check interprets positive decimal strings and milli
strings such as `1.25` and `250m`. Zero and negative values in those forms are
reported as nonpositive. Other quantity syntax, including exponent and binary
suffix forms, and non-string values are marked unsupported/uncertain rather
than assigned a value. An absent `spec.metrics` array produces no observations;
partial Pods entries are assessed from the fields present.

The helper validates no YAML, makes no Kubernetes API or metrics-server calls,
and does not establish metric availability or runtime scaling behavior. It is
not full Kubernetes quantity or schema validation. Results are advisory evidence
for a specialist and do not make policy decisions.
