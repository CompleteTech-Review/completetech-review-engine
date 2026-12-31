# Offline Helm Service traffic locality review

`inspectHelmServiceTrafficLocality` reports a static configuration conflict
when a rendered `v1` Service sets `internalTrafficPolicy: Local`, its non-empty
selector resolves to a supplied rendered workload in the same namespace, and a
supplied client placement and selected workload placement have disjoint finite
allowed node sets. Each finding names the Service, client workload and selected
workload with template path and document index, and includes the render revision
and chart identity in `helm-service-traffic-locality/v1` evidence.

Inputs are normalized and offline. The Service selector and workload labels are
provided explicitly because the render inventory retains resource identity and
source coordinates rather than manifest bodies. Workload labels represent the
pod template labels. Client and endpoint placements are caller-supplied finite
sets of node names; omitted placements remain unknown and do not create a
finding. An empty Service selector is treated as unresolved and produces no
finding. A common node suppresses the finding. `Cluster` policy, cross-namespace
placements, and incomplete or failed render inventories produce no conflict
claim. Source references must resolve to the expected resources in the same
render. Duplicate source references and malformed or oversized inputs are
rejected.

The helper bounds each top-level list and each label or node set to 10,000
entries, placement comparisons to 100,000, node and namespace names to 256
characters, and template paths to 512 characters. It does not run Helm, inspect Kubernetes endpoints, emulate
scheduling, contact a cluster, or observe traffic. `static_tool` evidence proves
only that the supplied selector and node sets have an empty intersection under
the given render and namespace; it is not evidence of an observed traffic
failure. Callers are responsible for truthful normalization, complete placement
sets, and binding the input to the intended render.
