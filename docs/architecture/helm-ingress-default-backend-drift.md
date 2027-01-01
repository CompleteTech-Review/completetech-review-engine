# Offline Helm Ingress default backend drift

`compareHelmIngressDefaultBackendDrift` compares the explicit
`spec.defaultBackend` declarations of retained `networking.k8s.io/v1` Ingress
resources across two verified, complete offline Helm render inventories
(`projectHelmRenderInventory`). Comparison is independent of named host and path
`rules`: an unchanged rule list never hides a changed, removed, or newly lost
default destination, and the helper never infers controller-specific fallback
behavior from catch-all rules or hostless paths.

## Inventory binding and resolution

- Every supplied `IngressDefaultBackendDeclaration` and
  `ServicePortDeclaration` must bind to an existing document in its
  corresponding render inventory by both resource identity (`apiVersion`,
  `kind`, `name`, `namespace`) and exact template coordinates (`templatePath`,
  `documentIndex`). Duplicate declaration coordinates and malformed or
  unbounded inputs throw `invalid normalized input`.
- Service lookups are scoped strictly to the Ingress namespace (defaulting to
  `default` when omitted). Services in other namespaces are never resolved.
- Named and numbered Service port references resolve to the declared
  `Service.spec.ports[].port` integer. Equivalent named and numeric references
  that resolve to the same `(namespace, service, port)` produce no drift.
- Duplicate Services matching `(namespace, name)` in the render inventory are
  reported as `ambiguous-service` in `unassessed` rather than selecting one
  arbitrarily. Duplicate matching ports are reported as `ambiguous-port`.
- Resource backends (`backend.resource`) are not treated as Services; they emit
  `unsupported-resource-backend` diagnostics and are listed in `unassessed`.

## Drift classification and inconclusive results

For retained Ingresses present in both inventories:

- `default-backend-changed`: both sides resolved to distinct
  `(namespace, service, port)` destinations.
- `default-backend-removed`: a resolved default backend was removed (`null` or
  omitted) in the `after` render.
- `default-backend-lost`: a previously resolved default backend now fails to
  resolve because of `missing-service` or `missing-port`.
- `default-backend-added`: recorded in `added` (separate from `findings`) when
  an Ingress without a default backend gains a resolved one.
- `unassessed`: missing declarations (`render-data-unavailable`,
  `prior-render-data-unavailable`), duplicate Ingresses (`ambiguous-ingress`),
  duplicate Services or ports, missing Service declarations, or unsupported
  resource backends.

Partial (`incomplete`) or `failed` renders return `status: 'inconclusive'` with
a `render-unavailable` diagnostic and empty findings. Differing `renderContext`
values return `status: 'inconclusive'` with `incomparable-render-context`.

## Evidence limits

All outputs are deterministically ordered and capped at `static_tool`. This
helper is internal to `@ctr/evidence` (no public export changes), operates on
offline normalized inputs only, and does not execute Helm, load YAML, query a
cluster, or predict runtime Ingress controller routing behavior.
