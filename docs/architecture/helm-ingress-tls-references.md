# Offline Helm Ingress TLS Secret reference observations

`inspectHelmIngressTlsReferences` extends rendered `networking.k8s.io/v1`
Ingress review beyond Service backends by checking explicit
`spec.tls[].secretName` references against a caller-supplied, metadata-only
inventory of `v1` Secret names, namespaces, and template coordinates from the
same render.

## Supported input

- `render`: expected render identity (`chart.name`, `chart.version`, and
  `renderRevision`). Every Secret and Ingress entry must carry the exact same
  render identity; any mismatch throws `render identity mismatch`.
- `completeNamespaces`: unique namespaces fully represented in the rendered
  inventory.
- `secrets`: metadata-only Secret entries (`render`, `path`, and `resource`
  with `documentIndex`, `apiVersion: 'v1'`, `kind: 'Secret'`, `name`, and
  optional `namespace`). Unexpected fields such as `data`, `stringData`, or
  `type` are rejected so certificate payloads are never accepted or inspected.
- `ingresses`: normalized Ingress entries (`render`, `path`, `resource` with
  `apiVersion: 'networking.k8s.io/v1'`, `kind: 'Ingress'`, and `spec.tls`).

All arrays and identifier fields are bounded and validated. Duplicate
`(path, documentIndex)` coordinates on Secrets or Ingresses are rejected.
Omitting `resource.namespace` defaults to `default`, matching
`helm-ingress-backends`.

## Reference classification and ordering

TLS entries without an explicit `secretName` are skipped and counted in
`skippedEntries`. For each explicit `secretName`:

- `resolved`: exactly one matching Secret exists in the Ingress namespace.
  `secretSource` records its template path and document index.
- `ambiguous-secret`: more than one Secret with the same namespace and name
  appears in the render. `secretSources` lists the matching coordinates in
  deterministic order.
- `missing-secret`: no matching Secret exists and the Ingress namespace is in
  `completeNamespaces`.
- `unknown-external-dependency`: no matching Secret exists and the Ingress
  namespace is omitted from `completeNamespaces` (incomplete render or external
  secret management).

Observations, `secretSources`, and optional `hosts` lists are sorted
deterministically so output does not depend on input array ordering.

## Uncertainty and evidence limits

All observations are emitted at `evidenceLevel: 'static_tool'` with
`evidenceCeiling: 'static_tool'`. This helper is internal to
`@ctr/evidence`, runs purely offline on caller-supplied normalized metadata,
and does not load YAML, invoke Helm, inspect certificate contents, verify key
pairs or expiry, contact a cluster, or validate live TLS termination. The
caller owns normalization, render completeness, and scope attribution.
