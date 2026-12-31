# Offline Helm Ingress exact route collisions

`inspectHelmIngressRouteCollisions` compares two caller-decoded inventories of
`networking.k8s.io/v1` Ingresses and Services. It reports newly introduced pairs
of HTTP routes only when both have an explicit Ingress class, the same explicit
namespace, the same normalized host and the same `Exact` path, and resolve to
distinct Service destinations. Host comparison lowercases the DNS name and removes one
trailing dot. Each collision retains both template paths and resource document
indexes, along with the resolved Service destinations.

Service destinations are resolved from the supplied inventory by namespace and
name, then by declared Service port. Named and numbered Ingress references are
equivalent when they resolve to the same declared Service port. Missing or
duplicate Services, missing or duplicate matching ports, wildcard hosts, missing
Ingress classes, missing Ingress or Service namespaces and controller-specific path
types are inconclusive and do not produce a collision. Callers must supply the
effective namespace explicitly when a Helm render omits it. Existing conflicting
route pairs in the `before` inventory are excluded; newly added route pairs are
reported even when either route already participated in a different pre-existing pair.

Results are capped at `static_tool` and describe potential configuration ambiguity
from the compared decoded inventories. They do not predict which controller wins,
validate the complete Kubernetes schema, execute Helm, contact a cluster, or
establish runtime routing behavior. The caller owns decoding and inventory
completeness.
