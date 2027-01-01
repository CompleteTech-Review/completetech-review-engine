# Helm headless Service publish readiness evidence

`compareHelmServicePublishUnready` compares two complete, caller-normalized Helm
render inventories. The caller supplies StatefulSet governing `serviceName`
observations and Service `clusterIP` and `publishNotReadyAddresses` settings,
bound to each resource by template path and document index. StatefulSets and
Services are joined by exact name within the same explicit namespace; the helper
does not infer a namespace or match duplicate render identities.

A finding is emitted for a retained StatefulSet only when its uniquely bound
governing Service is headless (`clusterIP: None`) on both sides and the setting
changes from `true` to `false` or is omitted (Kubernetes default false). Explicit
false and omitted false are preserved distinctly in the finding. Reverse changes
and ordinary Services do not produce findings. Missing Service matches, changed
governing Service names, ambiguous identities, and missing required observations
are reported as unassessed. Only complete render inventories are compared.

Inputs are bounded by the shared render inventory limit of 10,000 templates and
documents and 10,000 observations per side; normalized identifiers and paths
retain the inventory's restrictions. Results are deterministic and capped at
`static_tool`. This is evidence about supplied rendered configuration only: it
does not establish actual pod readiness, DNS publication, cluster state, or an
outage, and it does not authenticate render completeness or provenance. The
caller must supply trusted snapshots and normalized observations.
