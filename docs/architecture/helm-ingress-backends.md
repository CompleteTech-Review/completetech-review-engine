# Offline Helm Ingress backend observations

`inspectHelmIngressBackends` checks normalized `networking.k8s.io/v1` Ingress
default backends and HTTP paths against a caller supplied Service inventory. It
matches the Ingress namespace (defaulting to `default`), Service name, and the
declared Service port name or number. Numeric references compare with
`Service.spec.ports[].port`; `targetPort` is intentionally irrelevant. Resource
backends are reported as unsupported and are not treated as Services.

The caller supplies `completeNamespaces`, the namespaces fully represented in
the rendered inventory. An absent Service in one of those namespaces is
`missing-service`; an absent Service outside that scope is
`unknown-external-dependency`. Duplicate Services with the same namespace and
name are `ambiguous-service`. A found Service without the referenced declared
port is `missing-port`. Each observation retains the Ingress template path and
document index, the route (default backend or host/path), and, when found, the
Service source. Findings are capped at `static_tool` and describe only the
caller supplied render inventory; they do not claim deployment failure.

Inputs are already normalized objects. This helper does not load YAML, invoke
Helm, contact a cluster, analyze selectors, resolve resource backends, or infer
whether namespaces omitted from scope are truly external. The caller owns
normalization, render completeness and scope attribution. It supports only
Ingress v1 Service and resource backend shapes and validates service port
references as a single name or integer in the Kubernetes port range. It does
not validate the complete Kubernetes schema or resolve DNS, EndpointSlices,
traffic reachability, or runtime state.
