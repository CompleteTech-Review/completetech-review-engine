# Offline Helm webhook Service port review

`reviewHelmWebhookServicePorts` extends the normalized Helm webhook Service
identity check with a port comparison. It calls
`reviewHelmWebhookServiceLinks` first, so effective namespace handling, external
Services, duplicate Service identities, render completeness and configuration
source binding have the same outcomes as the identity projection.

Callers provide normalized Service port inventories keyed by template path and
document index, with each entry retaining `port` and optional `targetPort`.
Only a uniquely rendered Service can use its port inventory. The requested
webhook Service port is compared with the Service's `spec.ports[].port` values;
the default is 443 when no port is supplied. A matching `targetPort` by itself
does not satisfy a request. A missing port inventory, external or absent
Service, ambiguous Service identity, or incomplete/failed render remains
unresolved. Duplicate port inventory source coordinates and invalid port
numbers are rejected.

URL webhooks do not refer to Kubernetes Services and produce no port
observation. Observations retain configuration template coordinates and the
webhook index, plus the uniquely matched Service coordinates when available.
They are bounded to 10,000 normalized port entries and observations, and carry
only `static_tool` evidence. The projection consumes normalized input only; it
does not parse YAML, run Helm, contact a cluster, inspect credentials, or
establish network reachability.
