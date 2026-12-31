# Helm Service target protocol links

`inspectHelmServiceProtocolLinks` compares caller-normalized rendered Services
with pod template observations. Service selectors use exact `matchLabels` style
key/value matching against template labels in the same namespace. Omitted
resource namespaces use the supplied effective namespace. Only Deployment,
StatefulSet, DaemonSet and ReplicaSet observations are accepted as workloads.

Each Service port is checked independently against every selected workload
pod template. An omitted Service `targetPort` means its Service `port`. Numeric
targets match declared container port numbers; named targets match declared
container port names within that workload's containers. Named targets are
resolved separately for each workload, so replicas or workloads can expose
different numbers under the same port name. Omitted Service and container port
protocols use Kubernetes' TCP default. A target with declarations but no
protocol match is `protocol-mismatch`; no declaration is `no-target`; multiple
compatible declarations are `ambiguous-target`.

Incomplete or failed render input produces `unresolved` observations. A Service
with an empty selector or no matched workload is also unresolved because its
endpoints may be managed externally or outside the supplied inventory. The
helper does not infer endpoint reachability or absence from a missing workload.
The caller supplies the normalized inventory, its completeness, namespace
identities and effective namespace.

Inputs are bounded to 10,000 resources, ports, labels, containers and declarations.
Findings carry source identities and `static_tool` evidence only. This is
advisory static analysis: it does not render Helm, read external inventories,
contact a cluster, or establish deployed Service routing.
