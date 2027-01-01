# Offline Helm Service nodePort collision check

`findHelmServiceNodePortCollisions` is an internal helper for caller-normalized
`v1`/`Service` port declarations bound to `projectHelmRenderInventory`. Each
provided Service names its source document and a caller-declared cluster. It
reports pairs of explicit `nodePort` claims on distinct rendered Services when
the cluster, port number and supported protocol match. Different namespaces in
the same declared cluster are compared.

Omitted and zero `nodePort` values are ignored because allocation is dynamic.
`targetPort` values are not inputs and cannot create a finding. Omitted protocol
defaults to TCP; TCP, UDP and SCTP are compared separately. Unsupported protocol
strings are ignored because their allocation semantics are outside this check.
The check does not infer a cluster port range: any explicit integer from 1
through 65535 is eligible.

Each finding carries both Service identities and source references, each
service-port index and number, optional port name, nodePort and protocol. A
three claimant overlap yields all three unordered pairs. Ordering is stable by
cluster, protocol, nodePort, source and port index. The 10,000 item input limits
and 10,000 finding limit bound work; exceeding a limit or malformed normalized
input is rejected. An incomplete or failed render produces an inconclusive
result without findings. Complete render evidence is labeled `static_tool`.

Evidence establishes only that the supplied normalized render contains
overlapping explicit claims under the supplied cluster labels. It does not
authenticate the cluster labels, inspect raw YAML or live cluster allocations,
query Kubernetes, run Helm, establish whether scheduling or admission will
succeed, or prove that the render actually ran. Callers remain responsible for
the source normalization and cluster assignment.
