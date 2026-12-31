# Offline Helm Ingress port retarget detection

`inspectHelmIngressPortRetargets` compares normalized `before` and `after` Helm
renders to detect a `networking.k8s.io/v1` Ingress route that still resolves in
both renders but now selects a different Service port target. It delegates
missing-link checks to `inspectHelmIngressBackends` and returns those
`before` and `after` results separately from `findings`.

Routes are matched across renders by effective namespace (defaulting to
`default`), Ingress resource name, and either `default` backend or `path` route
(`host`, `path`, and `pathType`). Both numeric (`port.number`) and named
(`port.name`) backend references are resolved against the matched `v1` Service
in the same namespace. When `targetPort` is omitted on a Service port, it
defaults to that entry's numeric `port`, so an omitted `targetPort` and an
explicit matching `targetPort` are treated as equivalent.

A finding (`ingress-port-retarget`) is emitted only when:

- the effective namespace is listed in both `before.completeNamespaces` and
  `after.completeNamespaces`;
- the route appears unambiguously in both renders;
- the route resolves to the same Service name in both renders;
- the Service and referenced port entry are each unambiguous in both renders;
- the resolved Service `port` number or effective `targetPort` differs between
  `before` and `after`.

Incomplete namespaces, duplicate routes, duplicate matching port entries, and
Service name swaps produce separate `diagnostics` entries instead of retarget
findings. Missing Services, missing ports, ambiguous Services, and unsupported
resource backends remain in `before` and `after` backend observations.

All outputs are capped at `static_tool` and describe only the caller-supplied
normalized render inputs. This helper does not load YAML, invoke Helm, contact
a cluster, resolve EndpointSlices or DNS, evaluate pod selectors, or make
claims about live traffic or runtime reachability.
