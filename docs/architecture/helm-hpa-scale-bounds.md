# Offline Helm HPA scale bounds

`inspectHelmHpaScaleBounds` checks caller-normalized rendered resources through
`projectHelmRenderInventory`. Its `documents` detail records are keyed by the
same repository-relative template path and document index as the inventory.
Workload records provide the explicit `spec.replicas` value; HPA records provide
`spec.minReplicas`, `spec.maxReplicas`, and `spec.scaleTargetRef`. The caller is
responsible for deriving these values from the rendered documents consistently.

Only `apps/v1` Deployments and StatefulSets targeted by
`autoscaling/v2` HorizontalPodAutoscalers are compared. A target must match the
workload's namespace, API version, kind, and name. No namespace or Kubernetes
default is inferred. Both HPA bounds and workload replicas must be explicitly
present and valid; zero replicas and a zero minimum are valid. Values at either
bound are accepted. An explicit count outside the interval produces a finding
with both template paths and document indexes.

Incomplete and failed render inventories produce no findings and a
`render-unavailable` unresolved item. Missing or invalid explicit fields,
missing targets, duplicate HPA documents, and targets that match zero or multiple
workload documents remain unresolved. The result describes configuration
disagreement only. It does not infer runtime scale, apply manifests, parse YAML,
or contact Kubernetes. Results carry `static_tool` evidence; the helper does not
prove that Helm ran or authenticate caller-supplied normalized inputs.
