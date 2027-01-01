# Offline Helm container resource fit

`assessHelmContainerResourceFit` compares explicit CPU and memory requests with
limits in caller-normalized Helm render records. It reports a request only when
its magnitude exceeds the corresponding limit magnitude in the same exact unit.
It does not parse Kubernetes quantity strings or supply namespace defaults.

The caller supplies chart identity, render revision, completeness, repository
relative template paths, document indexes, workload identity, and named ordinary
and init containers. Each request and limit quantity is `{ magnitude, unit }`;
the magnitude must be a nonnegative safe integer, and callers must normalize both
sides to the same unit before comparison. An absent request or limit is not
compared. A present pair with different units emits `quantity-unit-mismatch`.

Findings are scoped by source document, workload identity, container group and
name, and resource. They retain chart identity, render revision, template path,
document index, workload identity, container identity, and both normalized
magnitudes. Findings and diagnostics are sorted deterministically. The helper
does not schedule pods, compare against cluster capacity, invoke Helm, or contact
a cluster. Its evidence ceiling is `static_tool`.

Failed and incomplete renders produce no comparisons and return a
`render-unavailable` diagnostic. Malformed normalized records, repeated source
document references, duplicate names within a container group, invalid
magnitudes or units, and top-level input overages are rejected. Traversal is
bounded to 10,000 templates and documents, 256 containers in each group per
workload, and 10,000 findings and diagnostics; output overages throw instead of
returning a truncated result. Only CPU and memory resource records are accepted.
