# Offline Helm resource field reference validation

`validateHelmResourceFieldReferences` inspects caller-decoded Kubernetes documents
from an offline Helm render. It reports `resourceFieldRef.containerName` values
that do not resolve uniquely within the pod template, at the `static_tool` evidence
level. It does not render YAML, run Helm, contact a cluster, or infer runtime values.

## Supported subset

Traversal follows the Pod, Deployment, ReplicaSet, DaemonSet, StatefulSet, Job,
and CronJob pod-template locations documented by the Helm volume reference
validator. Ordinary and init containers are indexed together within each pod
specification. Explicit `containerName` values must identify exactly one container
there; omitted names refer to the environment variable's declaring container and
need no cross-container lookup. References such as `secretKeyRef` are ignored.

Findings retain chart and render identity, template path and document index,
workload identity, declaring container location, environment variable name, and
the unresolved explicit container name. Duplicate names across either container
group are ambiguous. Names in another workload or document never satisfy a
reference.

## Conservative handling

- Failed and incomplete renders return a render diagnostic without findings.
- Malformed or over-limit container inventories suppress definite missing-name
  findings for that pod; malformed environment entries and over-limit env arrays
  produce diagnostics.
- A resource field reference does not establish the value Kubernetes will expose.
  In particular, a missing resource limit is not reported as a specific runtime
  value.
- Ephemeral containers and unsupported workload kinds are not inspected.
- Traversal is bounded by `HELM_RESOURCE_FIELD_LIMITS`; output overflow throws
  rather than returning a truncated result.
