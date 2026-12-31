# Offline HPA workload Resource requests

`assessHpaWorkloadResourceRequests` composes the existing autoscaling/v2
Resource metric validator with request checks against caller-supplied workload
inventory. It examines only valid CPU or memory Resource metrics with a
`Utilization` target. `AverageValue` targets are structurally validated by the
existing metric helper and do not depend on container requests.

For each applicable metric, the HPA must have an explicit namespace and complete
`scaleTargetRef`. The supplied inventory is bound to the same 40-character
review head and exact namespace, apiVersion, kind, and workload name. The
inventory lists regular containers and their declared requests. A missing
request is reported only for a complete inventory. Partial inventory is
reported as unavailable; duplicate container names are ambiguous. CPU and
memory are checked independently, and findings retain the metric index.

All observations are `model_inferred`. The helper does not query a cluster,
apply Kubernetes defaults, infer injected containers, or predict scaling
behavior. Callers must supply trustworthy inventory for the reviewed workload.
