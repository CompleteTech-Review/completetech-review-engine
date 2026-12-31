# Newly ambiguous named ports in rendered Pod templates

`compareHelmPodNamedPortAmbiguity({ base, head })` compares two caller-normalized
Helm renders. It reports one `pod-named-port-ambiguity` finding when a workload
had exactly one distinct declaration of a port name in the base and at least
two ordinary containers declare that name in the head.

For example, a server declares `web` on 8080 and its readiness probe names
`web`. A sidecar starts declaring `web` on 9090. The new declaration makes the
name ambiguous across the Pod even though the unchanged probe still has one
match in its own container. [Named probe checks](helm-named-probe-ports.md)
evaluate that separate, container-local question.

## Input and matching

Each render supplies `completeness` and `templates`. Each template has a relative
`path` and normalized `documents`. Supply the zero-based `documentIndex`, API
version, kind, name and optional namespace for each document. For the following
workloads, place the Pod specification's ordinary `containers` directly on the
normalized document, with a name and a `ports` array for each container. Use an
empty array for a container without ports.

- `v1` Pod
- `apps/v1` Deployment, ReplicaSet, DaemonSet and StatefulSet
- `batch/v1` Job and CronJob

Matching uses the exact API version, kind, namespace and workload name.
Omitted namespaces stay distinct from explicit ones, including `default`.
Moving a template or reordering documents preserves the match. Only explicit
port names participate. Within a container, repeated observations of the same
name, number and effective protocol count once. An omitted protocol defaults
to `TCP`. Different numbers or protocols can share a name, and equal numbers
under different names do not trigger this comparison. New or removed workloads,
new names, existing ambiguity and duplicates confined to one head container
produce no finding.

Each finding retains the workload, port name, single base declaration and
all distinct head declarations. Each declaration includes the container name,
container port, effective protocol, template path and document index. Findings
sort by namespace, API version, kind, workload name and port name. Declarations
sort by container, number and protocol. Text comparisons use code unit order.

## Inconclusive results and limits

An incomplete or failed render yields `inconclusive` with `render-unavailable`
diagnostics and no findings. If multiple documents on either side claim one
workload identity, the result is also `inconclusive`. An `ambiguous-workload`
diagnostic identifies the side and lists the sources by path and numeric
document index. The comparison skips that identity and retains findings for
independent workloads.

Each render allows up to 10,000 templates, 10,000 documents, 10,000 ordinary
containers and 10,000 port entries, counted before deduplication. Each source
path and index pair must be unique. Paths are limited to 512 characters and
identifiers to 256. Container names must be unique within the Pod. Port numbers
must be integers from 1 through 65535. Supported protocols are `TCP`, `UDP` and
`SCTP`. Malformed or oversized input throws `invalid normalized input`.

The evidence ceiling and each finding's level are `static_tool`. Callers own
rendering, normalization, completeness and revision binding. This internal
helper ignores Service ports, host bindings, init and ephemeral containers,
and unsupported resources. It does not parse YAML, run Helm, contact a cluster,
predict admission or routing, or establish that a probe ran or failed.
Package exports, tool execution and blocking policy are unchanged.
