# Offline HPA Resource metrics review

`assessHpaResourceMetrics` extends offline ScaleArchitect review to explicit
`autoscaling/v2` `Resource` metrics in already decoded HorizontalPodAutoscaler
manifests. It complements `assessHpaBaseline` (replica bounds and target
identity) and `compareHpaTargetInventory` (target inventory comparison) without
querying a cluster or duplicating workload target resolution.

An authorized caller supplies:

- `headSha`: the 40-character lowercase hex SHA of the reviewed head.
- `changes`: up to 100 decoded entries, each with a repository `file` (up to
  1,024 characters), optional `line`, and parsed `manifest` object.

Only `autoscaling/v2` `HorizontalPodAutoscaler` objects are inspected; all other
objects and API versions are ignored. At most 100 metric entries per manifest
are inspected; additional entries emit `metrics-limit-exceeded` with `unknown`
status.

## Observation contract

Every observation is bound to `headSha`, `file`, optional `line`, and (when
scoped to a metric entry) 0-based `metricIndex`, with `evidenceLevel` set to
`model_inferred` and `status` set to `valid`, `invalid`, or `unknown`.

### Invalid diagnostics (`status: 'invalid'`)

- `invalid-metrics`: `spec.metrics` is present and not an array.
- `invalid-metric`: a metric entry is not an object.
- `missing-metric-type`: a metric entry omits a nonempty `type`.
- `missing-resource`: a `Resource` metric omits its `resource` object.
- `missing-resource-name`: a `Resource` metric omits a nonempty `resource.name`.
- `missing-target`: a `Resource` metric omits its `resource.target` object.
- `missing-target-type`: `resource.target` omits a nonempty `type`.
- `inconsistent-target-fields`: `resource.target` sets value fields that do not
  match its declared `type` (`averageUtilization` for `Utilization`,
  `averageValue` for `AverageValue`).
- `missing-average-utilization`: a `Utilization` target omits
  `averageUtilization`.
- `invalid-average-utilization`: `averageUtilization` is not a positive 32-bit
  integer (zero, negative, fractional, and non-numeric values are rejected;
  integers above 100 are permitted).
- `missing-target-value`: an `AverageValue` target omits its required quantity
  field.
- `invalid-quantity`: a quantity field is empty, whitespace-only, non-finite, or
  not strictly positive.

### Unknown diagnostics (`status: 'unknown'`)

- `metrics-omitted`: `spec.metrics` is omitted, `null`, or `[]`, so effective metrics
  depend on cluster defaulting.
- `metrics-limit-exceeded`: `spec.metrics` has more than 100 entries.
- `unsupported-metric-type`: a metric kind other than `Resource` (such as
  `ContainerResource`, `Pods`, `Object`, or `External`).
- `unsupported-target-type`: a `resource.target.type` other than `Utilization`
  or `AverageValue` (including `Value`, which is not supported for Resource
  metrics in autoscaling/v2).
- `quantity-syntax-unknown`: a quantity value whose syntax cannot be resolved
  against canonical Kubernetes `resource.Quantity` forms (for example templates
  such as `${CPU_TARGET}`, non-canonical units such as `256mb`, or combined
  exponent-and-suffix forms such as `1e3Mi`).

### Valid diagnostic (`status: 'valid'`)

- `resource-metric-valid`: an explicit `Resource` metric passes all offline
  structural and value checks.

## Limits

This helper does not parse YAML, authenticate callers, query live clusters,
verify resource requests or metric server availability, resolve workload
targets, or prove runtime scaling behavior. Absence of an invalid observation
is not proof that a manifest is valid or deployable. Connecting these
observations to an authorized specialist run remains integration work.
