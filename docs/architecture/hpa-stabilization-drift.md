# Offline HPA stabilization drift review

`compareHpaStabilizationDrift` compares already parsed `autoscaling/v2`
`HorizontalPodAutoscaler` manifests supplied from two revisions. A retained HPA
is matched by its explicit namespace and name, then its `scaleTargetRef` must
match by API version, kind and name. The result reports a shorter explicit
`scaleDown` stabilization window or a longer explicit `scaleUp` window, with
both values and the current revision's file and optional line.

Both revision lists are limited to 100 changes, and file paths to 1,024
characters. Only exact retained HPA identities are compared. Added and removed
objects, unrelated resources and opposite direction changes do not produce a
drift observation. Duplicate namespace/name identities, incomplete identities,
or a changed target produce `comparison-indeterminate` observations. A missing
window is never filled with a Kubernetes/controller default. If a window is
present on only one side, invalid, or the direction is disabled on either side
and that prevents comparison, the result is also indeterminate.

These observations describe configuration changes only. They do not establish
an outage, predict runtime scaling, or recommend a safe threshold. The helper
does not parse YAML, authenticate or bind caller-supplied revisions, contact a
cluster, or infer controller defaults. Every observation uses
`evidenceLevel: 'model_inferred'`.
