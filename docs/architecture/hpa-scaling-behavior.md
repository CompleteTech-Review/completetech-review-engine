# Offline HPA scaling behavior review

`assessHpaScalingBehavior` is a bounded, deterministic internal helper in
`@ctr/review` that inspects explicit `spec.behavior` declarations on already
parsed `autoscaling/v2` `HorizontalPodAutoscaler` manifests. It complements
`assessHpaBaseline` and `compareHpaTargetInventory` without changing shared
exports, specialist manifests or UI.

## Scope and input limits

- `headSha`: 40-character lowercase hexadecimal SHA supplied by an authorized
  caller.
- `changes`: up to 100 entries. Each entry contains a repository `file` path
  (up to 1,024 characters, trimmed length > 0), an optional positive safe integer
  `line`, and an already decoded `manifest`.
- `policies`: up to 100 entries inspected per direction (`scaleUp` and
  `scaleDown`). When more than 100 entries are present, `too-many-policies` is
  emitted and inspection stops at entry 100.

File paths and optional line numbers are preserved verbatim on every emitted
observation alongside `headSha`. Unrelated kinds and unsupported API versions
(such as `autoscaling/v1` and `autoscaling/v2beta2`) are ignored.

## Documented Kubernetes field constraints

Checks follow the documented Kubernetes `autoscaling/v2` specification for
[`HorizontalPodAutoscalerBehavior`](https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/horizontal-pod-autoscaler-v2/#HorizontalPodAutoscalerBehavior)
and the [scaling policies](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#scaling-policies)
and [stabilization window](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#stabilization-window)
constraints:

- `spec.behavior`: optional object; `scaleUp` and `scaleDown` are inspected
  independently.
- `stabilizationWindowSeconds`: optional integer in `[0, 3600]` seconds.
- `selectPolicy`: optional string enum; allowed values are `Max`, `Min` and
  `Disabled`. `Disabled` is valid and turns off scaling in that direction.
- `policies`: optional array of `HPAScalingPolicy` objects. Mixed `Pods` and
  `Percent` entries in the same array are valid.
  - `type`: required string enum; `Pods` or `Percent`.
  - `value`: required positive 32-bit integer in `[1, 2147483647]` (not capped
    at 100 for `Percent`).
  - `periodSeconds`: required integer in `[1, 1800]` seconds.

Omitted optional fields (including parsed `null` values) do not produce
invented defaults or observations.

## Evidence ceiling and limits

Every observation carries `evidenceLevel: 'model_inferred'`. This helper does
not parse YAML, authenticate callers, connect to Kubernetes, run load tests or
predict runtime scaling performance. Absence of an observation is not proof that
a manifest is valid or deployable. Connecting it to an authorized specialist
run remains integration work.
