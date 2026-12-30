# Offline Helm Service port name review

`reviewHelmServicePortNameConflicts` checks normalized Kubernetes Service port
declarations against a projected Helm render inventory. Callers provide each
Service's normalized port names, in source order, keyed by template path and
document index. Findings retain that source, the Service identity and the
zero-based positions of the affected ports.

Within one Service, every repeated explicit name is reported even when the
ports use different protocols. Every unnamed port is reported when that
Service declares more than one port. A single unnamed port is valid here,
distinct names are valid, and names may be reused by separate Services.
Matching is scoped to a Service declaration, never across the chart.

Only core `v1` Services are inspected. Unsupported resource versions, external
Service declarations, incomplete or failed renders, and rendered Services
without normalized port details produce diagnostics and an inconclusive
result. These cases do not become clean results. Complete, supported input
with no conflicts is complete. Results carry a `static_tool` evidence ceiling.

This helper does not parse manifests, run Helm, resolve pod target ports,
match ingress backends, or contact a cluster. The caller must provide trusted,
complete normalized port declarations for the rendered Services. Port checks
are deterministic, bounded to 10,000 resources, declarations and ports, and
do not establish runtime reachability or Kubernetes acceptance.
