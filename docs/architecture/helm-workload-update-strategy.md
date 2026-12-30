# Offline Helm workload update strategy evidence

`inspectHelmWorkloadUpdateStrategies` checks caller-normalized rendered
Deployment and StatefulSet strategy data. Each finding includes the chart
identity, workload identity (including namespace when supplied), and the Helm
template path and document index. Source coordinates distinguish documents in a
multi-document template.

The check reports an explicit Deployment `Recreate` strategy or StatefulSet
`OnDelete` strategy when its strategy object also contains `rollingUpdate`.
These combinations indicate settings that can remain after changing strategy
type. Explicit `RollingUpdate` settings are accepted. Omitted strategy types are
left alone because Kubernetes supplies defaults, and versions other than
`apps/v1` are left alone because their strategy semantics are not established by
this check. Other workload kinds are ignored.

Incomplete and failed renders produce no findings and include a
`render-unavailable` diagnostic. Findings and diagnostics carry only
`static_tool` evidence. This is an offline consistency check of normalized
rendered input; it does not render a chart, apply manifests, calculate rollout
capacity, or establish rollout or workload availability. The caller is
responsible for normalization and render completeness.
