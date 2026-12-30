# Offline Helm HPA scale target links

`linkHelmScaleTargets` connects caller-decoded `autoscaling/v2`
`HorizontalPodAutoscaler.spec.scaleTargetRef` declarations to workload identities
in one caller-decoded render. Each HPA reference is bound to a template path and
document index, and each successful link returns the workload's source location.
The comparison uses exact API version, kind, name and namespace identity within
the supplied chart and render revision.

The caller marks each reference as `chart` or `external`. A missing target is
reported only for a caller-declared chart-owned reference, and only when render
completeness is `complete`. External targets are reported as external without
requiring a matching in-chart workload. An HPA without an explicit namespace is
inconclusive because this helper does not resolve Helm or Kubernetes namespace
defaults. Duplicate target identities and incomplete or failed renders are also
inconclusive. Template array order does not bind references; source identity is
the template path and document index.

The helper inspects `apps/v1` Deployment, ReplicaSet, DaemonSet and StatefulSet
documents. It is bounded to 10,000 templates, documents, references and output
observations. Results are sorted by HPA source location and carry `static_tool`
evidence. The caller supplies decoded documents and ownership declarations; the
helper does not execute Helm, parse YAML, discover cluster resources or establish
that a resource can actually scale.

This complements ScaleArchitect's metric checks by checking whether a declared
HPA target identity connects to a rendered workload. Metric checks assess the
HPA's configured metrics and scaling inputs; a successful target link does not
validate those metrics or claim runtime scaling capability.
