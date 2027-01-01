# Offline HPA direction-disabled comparison

`compareHpaDirectionDisabled` is a bounded, deterministic internal helper in
`@ctr/review` that complements `assessHpaScalingBehavior`. It compares paired
already-parsed `autoscaling/v2` `HorizontalPodAutoscaler` manifests to identify
retained HPAs where an explicitly enabled scaling direction (`Max` or `Min`)
becomes `Disabled`.

It does not modify package exports, specialist manifests or runtime activation.

## Supported input and bounds

- `headSha`: 40-character lowercase hexadecimal SHA supplied by an authorized
  caller.
- `before` and `after`: arrays of up to 100 entries each. Each entry provides
  a nonempty repository `file` path (up to 1,024 characters), an optional
  positive safe integer `line`, and an already decoded `manifest`.
- Resource identity fields (`metadata.namespace`, `metadata.name`, and
  `spec.scaleTargetRef.{apiVersion,kind,name}`) must be nonempty strings of at
  most 253 characters.

Unrelated kinds and unsupported API versions (such as `autoscaling/v1`) are
ignored. HPAs present on only one side (added or removed) are not retained and
produce no observations.

## Matching and observation codes

`scaleUp` and `scaleDown` are evaluated independently on retained HPAs matched
by exact `(namespace, name)`.

- `direction-disabled`: an explicitly enabled `selectPolicy` (`Max` or `Min`)
  became `Disabled` on the same `(apiVersion, kind, name)` scale target.
- `target-changed`: the retained HPA's `spec.scaleTargetRef` changed between
  `before` and `after`. Direction transitions are not reported as confirmed
  disables against the same target.
- `behavior-unknown`: explicit behavior or `selectPolicy` information is
  missing, `null`, or invalid where a transition to or from `Disabled` (or from
  an explicitly enabled state) cannot be confirmed. No cluster defaults are
  assumed.
- `duplicate-identity`: multiple HPA manifests share the same `(namespace,
name)` on at least one side. All source locations are preserved in sorted
  order and no single declaration is arbitrarily selected.
- `invalid-identity`: an `autoscaling/v2` HPA manifest omits or has invalid
  identity fields (`metadata.namespace`, `metadata.name`, or
  `spec.scaleTargetRef`).

Unchanged `Disabled`, re-enablement (`Disabled` to `Max` or `Min`), and
enabled-to-enabled transitions produce no observations.

Output observations are deterministically sorted regardless of input manifest
order and preserve `headSha` alongside both source locations when paired.

## Uncertainty and evidence limits

Every observation carries `evidenceLevel: 'model_inferred'`. This helper does
not parse YAML, infer Kubernetes cluster defaults, authenticate callers, query
clusters, execute load tests or predict traffic capacity. Absence of an
observation does not prove that a manifest is valid or safe to deploy. Wiring
it into an authorized specialist run remains separate integration work.
