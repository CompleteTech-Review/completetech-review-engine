# Offline Helm Service ExternalName transition checks

`findHelmServiceExternalNameTransitions` compares caller-normalized before and
after renders. It reports references in the before render that target a retained
Service whose type changes to `ExternalName`, preserving each referenced old
Service port identity and identifying whether the matching route now uses a
different port identity.

Services pair by exact API version, kind, name, and namespace; omitted namespace
is distinct from explicit namespaces. Ingress references pair by source resource
identity, template path, document index, and caller-provided stable `routeId`.
The reference's explicit namespace and Service name must match the Service in
the before render. A named port matches by exact name; a numeric port matches by
exact Service port number. A missing Service port does not create a finding.

A finding is `retained` when the paired reference still selects the same port
identity, and `changed` when it selects another port identity on that same
Service. References removed or retargeted to another Service do not count as
consumers of the transitioned Service. A prior type omitted in normalized data
means Kubernetes' default `ClusterIP`. Services already `ExternalName` and
Services that do not transition to `ExternalName` are ignored.

Both revisions must be complete. Otherwise the result is inconclusive and has
no findings. Inputs and per-Service port lists are bounded to 10,000 entries;
identifiers and paths are validated, and duplicate Service identities, port
identities, reference identities, or source locations are rejected. Results are
sorted deterministically and carry `static_tool` evidence.

This is a configuration transition report only. It does not determine whether
an Ingress controller accepts a target, resolve DNS, or inspect a live cluster.
The caller supplies normalized inventories and is responsible for their
completeness and accuracy.
