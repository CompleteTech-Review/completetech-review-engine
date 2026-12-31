# Offline Helm Service NodePort conflict detection

`findHelmServicePortRangeConflicts` detects collisions between explicit
`nodePort` assignments inside a single normalized Helm cluster inventory. It
operates strictly offline on caller-supplied `v1` `Service` documents and caps
every finding, diagnostic, and the top-level `evidenceCeiling` at `static_tool`.

## Scope and allocation rules

- Collisions are evaluated per `(nodePort, protocol)` pair across all
  allocating Services in the render, regardless of namespace. Omitted
  namespaces are preserved as omitted and are never inferred to be `default`.
- Omitted `ServicePort.protocol` defaults to `TCP` (matching the Kubernetes
  Service specification) and sets `protocolDefaulted: true` on the claim.
  Different transport protocols (`TCP`, `UDP`, `SCTP`) on the same port number
  do not collide.
- `NodePort` Services and `LoadBalancer` Services (unless
  `allocateLoadBalancerNodePorts: false`) allocate NodePorts. `ClusterIP`
  (including omitted `spec.type`), `ExternalName`, and `LoadBalancer` Services
  with `allocateLoadBalancerNodePorts: false` are treated as nonallocating; any
  explicit `nodePort` on them is counted under `nonAllocatingNodePortCount`
  rather than reported as a conflict.
- Ordinary service `port` values are never compared as NodePorts. On
  allocating Services, an omitted `nodePort` or `nodePort: 0` is counted as an
  automatic allocation (`automaticAllocationCount`).
- Two distinct entries in the same Service's `spec.ports` array that claim the
  same `(nodePort, protocol)` produce a `same-service` conflict; claims across
  different Service documents produce a `cross-service` conflict. Separate
  `(templatePath, documentIndex, portIndex)` locations are preserved on every
  claim.
- Exact duplicate observations of the same `(templatePath, documentIndex)`
  document are deduplicated and counted in `duplicateObservationCount`.
  Contradictory observations for the same `(templatePath, documentIndex)` are
  rejected as malformed input.

## Inconclusive states and bounds

Conflicts are reported only when `completeness` is `'complete'` and
`allocationScope` is `'cluster'`. Otherwise the result is marked
`status: 'inconclusive'` with an empty `conflicts` array and deterministic
diagnostics (`render-unavailable` and/or `allocation-scope-unknown`).

Templates, documents, and ports are each bounded to `10_000` entries, and
output is sorted deterministically by `(nodePort, protocol)` and
`(templatePath, documentIndex, portIndex)`.

## Out of scope

- Live cluster NodePort availability and already-allocated runtime ports.
- Cluster-specific allowed NodePort ranges (any integer in `1..65535` is
  checked for collisions).
- Running Helm, kubeconform, or any external binary, or contacting a cluster.
- Package exports or publication changes.
