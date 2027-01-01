# Helm Ingress path contracts

`inspectHelmIngressPathContracts` checks path and pathType fields in normalized
rendered `networking.k8s.io/v1` Ingress resources. It is an offline static check:
it does not contact a cluster, inspect certificates, infer controller behavior or
analyze route collisions.

Every HTTP path route needs a nonempty path and a pathType of `Exact`, `Prefix`,
or `ImplementationSpecific`. `Exact` and `Prefix` paths must begin with `/`;
`/` is a valid root path. `ImplementationSpecific` only receives the common
nonempty path and supported pathType checks. Its matching behavior is left to the
Ingress controller and is not inferred here. A default backend has no path route
and is not checked by this contract.

Resources with another API version receive an `unsupported-api-version`
diagnostic and are not interpreted as v1 routes. Each finding carries the render
revision, resource API version/name/namespace, template path, document index,
and route index within that Ingress. Route indexes advance across HTTP rules,
including rules that repeat a host. Findings preserve rendered input order.

The checker accepts at most 10,000 resources and 10,000 reported diagnostics;
individual template paths are limited to 512 characters and route paths to
2,048 characters. Malformed normalized structures and overlarge values are
rejected. Results have a `static_tool` evidence ceiling and do not establish
that a chart was rendered or that a cluster accepted the resource.
