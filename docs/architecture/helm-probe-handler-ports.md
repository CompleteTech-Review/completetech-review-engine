# Offline Helm probe handler port comparison

`compareHelmProbeHandlerPorts` compares caller-normalized before and after Helm
renders. It uses the named probe port validator's supported workload documents,
readiness, liveness and startup probe fields, HTTP GET and TCP socket handlers,
container-local named port inventories, and template path/document index source
coordinates. It considers a probe retained when workload kind, namespace and name,
container, probe kind, handler and named reference are unchanged. Template paths
and document indexes are evidence coordinates, not identity, so a probe can be
matched after a template move or document reordering.

A retained probe is reported as `probe-port-retargeted` only when its named port
resolves uniquely in both renders and the two `containerPort` values differ. Both
numbers and the before and after source coordinates are preserved. If either
inventory is missing, the name is unknown, or duplicate port declarations make it
ambiguous, the result is `probe-port-unresolved` with each side's resolution
status. Duplicate probe identities in either render are not paired. Numeric
references and changed handlers or named references are outside this comparison.

Incomplete or failed renders produce a render-unavailable diagnostic and no
findings. Results have a `static_tool` evidence ceiling: this helper consumes
normalized render data only, does not invoke Helm, and does not establish live
probe success or workload health.
