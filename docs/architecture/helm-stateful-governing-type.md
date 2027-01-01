# Offline Helm StatefulSet governing Service type transitions

`compareHelmStatefulGoverningType` checks whether an existing `apps/v1` `StatefulSet`
loses a headless governing `v1` `Service` when that Service explicitly transitions
`spec.clusterIP` from `None` to a concrete IPv4 or IPv6 address across two normalized
Helm renders produced by `projectHelmRenderInventory`.

The helper is internal to `@ctr/evidence` and runs completely offline. It is not
exported from the package root and is not wired into runtime execution.

## Matching and classification

- Both renders must share the same `chart.name` and `renderContext`, and both must
  have `completeness === 'complete'`. Mismatched contexts return
  `incomparable-render-context`; incomplete or failed renders return
  `render-unavailable`.
- StatefulSets and Services are matched by effective `(namespace, name)` using each
  resource's explicit namespace or the render's `effectiveNamespace`.
- A transition (`headless-governing-service-type-changed`) is reported only when the
  same StatefulSet keeps the same resolved `serviceName` in both renders, neither
  identity is duplicated, the Service is not external, `before` has explicit
  `clusterIP: 'None'`, and `after` has an explicit concrete IP literal validated via
  `node:net` `isIP`.
- Each confirmed transition includes both the StatefulSet and Service coordinates
  (API version, kind, namespace, name, and `before`/`after` template source
  references), plus `beforeClusterIP`, `afterClusterIP`, and optional service types.
- One Service governing multiple StatefulSets reports one transition per affected
  StatefulSet. Equal names in different namespaces remain independent.

## Distinguished non-transition cases

- `duplicate-identity`: multiple StatefulSet or Service documents resolve to the same
  `(namespace, name)` in a render; affected coordinates are excluded from confirmed
  transitions.
- `governing-service-renamed`: the StatefulSet changed `serviceName` between renders.
- `governing-service-external`: the Service has `serviceType: 'ExternalName'` or is
  listed in `externalServices`.
- `governing-service-omitted` / `governing-service-unresolved`: the StatefulSet's
  `serviceName` observation is missing, omitted, or unresolved.
- `governing-service-missing`: the referenced `v1` `Service` is absent from `before`,
  `after`, or both renders.
- `clusterip-omitted` / `clusterip-unresolved`: the matched Service observation is
  missing or its `clusterIP` is omitted or unresolved rather than an explicit `None`
  or IP literal.

## Bounds, determinism, and limitations

- Input arrays (`resources`, `statefulSets`, `services`, `externalServices`) and
  output arrays (`transitions`, `diagnostics`) are bounded to 10,000 entries. When
  output exceeds the bound, `truncated` is `true`.
- Diagnostics and transitions are sorted deterministically by code-unit order so
  reordering inputs produces identical output.
- All outputs carry `evidenceLevel: 'static_tool'` and
  `evidenceCeiling: 'static_tool'`.
- The helper does not parse raw YAML, render charts, contact a cluster, verify Helm
  provenance, or predict live DNS records, pod identities, or rollout behavior.
