# Offline Helm NodePort conflict review

`findHelmServicePortRangeConflicts` checks normalized Service port observations
against one projected Helm render inventory. Each observation names the exact
template path and document index of a rendered core `v1` Service. The caller
supplies the effective namespace for Services without an explicit namespace;
explicit resource namespaces take precedence. Output claims retain chart source
coordinates and the index of each Service port entry.

Only an explicit `nodePort` on a `NodePort` Service or an allocating
`LoadBalancer` Service is a claim. An omitted nodePort is automatic allocation,
and the ordinary Service `port` is never treated as a nodePort. `ClusterIP` and
`ExternalName` do not allocate node ports. A LoadBalancer observation with
`allocateLoadBalancerNodePorts: false` is also nonallocating. Omitted protocol
means Kubernetes' `TCP` default; `TCP`, `UDP` and `SCTP` are separate allocation
keys. Two or more distinct port entries claiming the same nodePort and protocol
form one conflict, including multiple entries in one Service.

Exact repeated observations of the same source document are deduplicated. A
different observation for the same source document is rejected, as are
references to non-Service or absent documents, malformed identities or ports,
invalid protocols, and inputs beyond 10,000 services or port entries. Conflicts
and claim locations are sorted deterministically. Incomplete or failed renders
return `inconclusive` with no conflicts because allocation scope is not known.

This offline review detects collisions within the supplied rendered inventory.
It does not check live cluster availability, cluster-specific NodePort ranges,
or allocation by resources outside that inventory. Results carry only the
`static_tool` evidence ceiling; the caller is responsible for trusted
normalization, render identity, and completeness.
