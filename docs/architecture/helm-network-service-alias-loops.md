# Offline Helm ExternalName alias loops

`inspectHelmNetworkServiceAliasLoops` compares two normalized inventories of
rendered `v1` Services from the same chart. The caller supplies a single
`clusterDomain` and a `before` and `after` render. Each render carries the
chart name and version, render revision, completeness and Services. Each Service
has a name, optional explicit namespace, template path, zero-based document
index and the decoded `type` and `externalName` fields when present. Include
ordinary Services so the check can distinguish a terminal Service from a
missing target. The caller owns extraction, completeness and revision binding.

## Matching and evidence

Only `ExternalName` creates an edge. Its target must match
`<name>.<namespace>.svc.<clusterDomain>` exactly after lowercasing ASCII DNS
names and removing one optional final dot. Both endpoints must be unique in
that render. An alias can cross namespaces. The check supplies no default
namespace, cluster domain or DNS search suffix.

A finding represents one directed cycle in the complete `after` inventory.
It requires a new member or a changed normalized alias at a unique prior
Service. Matching uses `namespace/name`, so moving a template or renumbering
a document preserves identity. A reversed three-Service loop has different
edges and counts as new. A duplicate prior identity alone cannot establish a
change. If either render is incomplete or failed, the result is
`inconclusive` with only a `render-unavailable` diagnostic and no findings.

The `witness` starts at the lexicographically smallest member and follows
each edge once, including the edge back to the start. A self loop has one
edge. For example, given `a → b → c → b`, the witness contains `b → c` and
`c → b`. The separate `incoming` list contains `a → b`. Adding an incoming
alias to an unchanged cycle creates no finding. Each edge carries its current
source and, when unambiguous, its prior source and prior resolved target.
Both render identities stay on the result.

Diagnostics identify the render side and source locations for missing
namespaces, duplicate declarations, short names, outside domains, unsupported
name shapes and missing or ambiguous targets. They omit arbitrary document
fields and outside hostnames. Duplicate Services are excluded locally so
independent loops remain reviewable. Diagnostics follow render and identity
order, with locations sorted by path and document index.

## Bounds and limits

Each render accepts at most 10,000 Services. Chart and revision identifiers
are limited to 256 characters and relative template paths to 512. Service
names and namespaces are lowercase DNS labels of at most 63 characters. DNS
names allow 253 characters plus the optional final dot. Malformed inputs,
repeated source coordinates and different chart names raise a generic error.

The helper removes vertices with no incoming edges until only cycles remain.
Processing removed vertices in reverse order associates each incoming alias
with its cycle without recursion or repeated copies of shared paths. Sorting
takes O(n log n) time. Graph traversal and storage are linear.

The internal `helm-network-service-alias-loops/v1` result is capped at
`static_tool`. It describes the supplied render data only. The helper never
runs Helm, queries DNS, infers ownership of outside names or contacts a
cluster. It cannot establish deployment, runtime reachability or an outage.
