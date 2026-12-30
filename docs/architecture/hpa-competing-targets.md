# Offline HPA competing target inventory

`findHpaCompetingTargets` identifies distinct `autoscaling/v2`
`HorizontalPodAutoscaler` manifests in one trusted head and cluster inventory
that declare the same target. It compares the explicit target namespace,
`apiVersion`, kind, and name. Both the review head and cluster scope must match
the caller supplied inventory binding; stale bindings are refused.

Each HPA is identified by its explicit `metadata.namespace` and `metadata.name`.
Repeated observations of that same HPA and target are deduplicated, with every
distinct source file and optional line retained. A single HPA observed with
different targets is reported as contradictory and is not counted as multiple
controllers. Conflict groups and their HPA names and source locations are
sorted for stable output.

The result reports `competing-targets` when at least two distinct, consistently
observed HPAs target one exact identity. It reports `contradictory-observations`
when one HPA has conflicting declarations, and `coverage-unknown` when an HPA
has incomplete identity or target data, or the caller marks inventory coverage
incomplete. A complete inventory with no conflict or contradiction is `clean`.
Only `autoscaling/v2` HPA manifests are considered. Observations use the
`model_inferred` evidence level.

This describes manifests only. It does not connect to Kubernetes, establish
which manifests are deployed, evaluate metrics or scaling behavior, or make
policy decisions. Cluster access, runtime validation, and policy remain outside
this helper.
