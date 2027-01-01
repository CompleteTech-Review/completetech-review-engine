# Helm Service appProtocol drift

`compareHelmServiceAppProtocolDrift` compares rendered `v1` `Service` ports
across two caller-normalized Helm render revisions (`before` and `after`) to
report lost or replaced `appProtocol` hints when the port's effective transport
`protocol` and effective `targetPort` stay stable.

## Input contract

Callers supply `{ before, after }` normalized render revisions for the same
chart name. Each revision must provide:

- `chart`: `{ name, version }` validated identifiers; `before.chart.name` must
  equal `after.chart.name`.
- `renderRevision`: validated revision identifier for render provenance.
- `completeness`: `'complete' | 'incomplete' | 'failed'`.
- `templates`: up to 10,000 templates with normalized relative `path` values
  (no leading `/`, no `.` or `..` segments) and up to 10,000 total documents
  and 10,000 total Service port entries per revision.
- `documents`: each document supplies a non-negative safe integer
  `documentIndex`, `apiVersion`, `kind`, `name`, optional `namespace`, and
  unique `(templatePath, documentIndex)` within its revision. Non-`v1` or
  non-`Service` documents are validated for base metadata and ignored.
- `ports` on `v1` `Service` documents: optional array of port entries with
  required `port` (`1..65535`), optional `name`, optional `targetPort`
  (`1..65535` or identifier string), optional transport `protocol`
  (`'TCP' | 'UDP' | 'SCTP'`), and optional `appProtocol` (non-empty Kubernetes
  service/qualified protocol string up to 317 characters with no whitespace;
  absent hints must be normalized to `undefined`).

Malformed, out-of-range, duplicate-source, mismatched-chart, or over-limit
inputs throw `Error('invalid normalized input')` even when a revision is marked
`incomplete` or `failed`.

## Matching and classification

- **Retained Services**: matched strictly by `(namespace, name)` on `v1`
  `Service` documents. An omitted `namespace` matches only an omitted
  `namespace` and stays distinct from explicit namespaces such as `default`,
  because Helm release namespace resolution is caller-owned.
- **Port identity**:
  - **Unambiguous name**: named ports match strictly by exact `port.name`
    independent of template, document, or port list ordering.
  - **Supported single-port identity**: when both revisions of a retained
    Service declare exactly one port, both omit `name`, and both expose the
    same Service `port` number, they match via `portMatch: 'single-port'`.
  - Renamed ports (including transitions between unnamed and named ports) and
    unnamed single-port Services whose Service `port` number changed do not
    match and emit no finding.
- **Transport stability and distinctness**:
  - Transport `protocol` defaults to `'TCP'` when omitted; `targetPort`
    defaults to `port` when omitted.
  - Application protocol hints (`appProtocol`) are kept strictly distinct from
    transport `protocol`: transport `protocol` never satisfies or defaults
    `appProtocol`, and `appProtocol` never overrides transport `protocol`.
  - Drift is evaluated only when both effective transport `protocol` and
    effective `targetPort` stay equal across revisions. Changes in transport
    `protocol` (including `'UDP'` to omitted `'TCP'`) or effective `targetPort`
    (including named-to-numeric changes that cannot be proven equivalent without
    pod inventory) suppress `appProtocol` drift reporting.
- **Separate output categories**:
  - `removed` (`service-port-app-protocol-removed`): a prior `appProtocol` hint
    was omitted in `after`.
  - `replaced` (`service-port-app-protocol-replaced`): a prior `appProtocol`
    hint changed to a different `appProtocol` value in `after`.
  - Newly added `appProtocol` hints (`undefined` to a string) and unchanged
    hints produce no finding.
  - Every finding includes `service`, `port`, `beforePort`, optional `portName`,
    `portMatch`, `protocol`, `protocolDefaulted`, `targetPort`,
    `targetPortDefaulted`, `beforeAppProtocol` (and `afterAppProtocol` for
    replacements), `templatePath`, `documentIndex`, `beforeSource`,
    `afterSource`, and `evidenceLevel: 'static_tool'`.

## Diagnostics and incomplete renders

- `render-unavailable`: when either revision's `completeness` is `'incomplete'`
  or `'failed'`, the comparator returns `status: 'inconclusive'` with empty
  `removed` and `replaced` arrays.
- `duplicate-service-identity`: duplicate `(namespace, name)` Services within a
  revision suppress drift comparison for that Service and report all sorted
  source locations.
- `duplicate-port-identity`: repeated `port.name` values within a Service
  suppress comparison for that port name while still checking unambiguous
  sibling ports.
- `unsupported-unnamed-port`: unnamed ports on a multi-port Service are not
  matched and are reported in diagnostics.

## Limitations and evidence ceiling

All outputs carry `evidenceCeiling: 'static_tool'` under
`helm-service-app-protocol-drift/v1`. This module performs static comparison of
caller-normalized Helm render inventories only:

- It does not execute Helm, parse YAML, contact a Kubernetes cluster, inspect
  Ingress/Gateway/service-mesh configuration, or infer actual client, proxy, or
  backend protocol behavior.
- It does not resolve named `targetPort` strings against pod container port
  numbers, so switching between a named and numeric `targetPort` is treated as
  a `targetPort` change rather than proven equivalent.
- Callers remain responsible for chart rendering, namespace normalization, render
  completeness, and provenance integrity.
