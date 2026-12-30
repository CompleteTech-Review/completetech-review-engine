# Offline Helm named probe port evidence

`projectHelmNamedProbePorts` checks caller-normalized workload documents from a
Helm render. For each readiness, liveness or startup probe with an HTTP GET or
TCP socket action and a string port, it looks up that name only in the declaring
container's port inventory in the same document. Numeric ports, omitted probes,
and probes without an explicit port name are outside this check.

Observations retain the template path, document index, workload identity,
container name, probe kind, protocol and target. A single match is `resolved`;
the matching numeric container port is included. Findings distinguish `missing`
(the normalized container omitted its port inventory), `unknown` (the inventory
exists but has no matching name), and `ambiguous` (more than one declared port
has that name). A matching name in a sibling container never resolves the
declaring container's target.

Only complete renders produce observations or findings, and those results carry
`static_tool` evidence. Incomplete and failed renders return no port conclusions
and a render-unavailable diagnostic. This helper consumes normalized data only:
it does not parse templates or raw manifests, make HTTP requests, execute probes,
or establish that a workload or service is healthy. The caller remains
responsible for the render and normalization claims.
