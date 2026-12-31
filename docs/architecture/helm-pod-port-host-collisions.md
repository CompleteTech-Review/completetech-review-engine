# Offline Helm Pod hostPort collision check

`findHelmPodPortHostCollisions` is an internal offline helper in `@ctr/evidence`
that inspects regular container `ports` declarations within each rendered
`v1`/`Pod` document from a bound `projectHelmRenderInventory` result.

## Rules

- Only explicit nonzero `hostPort` values (`1`–`65535`) are compared. Omitted
  `hostPort` and `hostPort: 0` are ignored.
- Protocol defaults to `TCP` when omitted. Explicit `TCP`, `UDP`, and `SCTP`
  are compared exactly; the same port number on different protocols does not
  collide. Other protocol strings are reported as `unsupported-protocol`
  diagnostics and leave the result `inconclusive`.
- Host IP normalization supports canonical IPv4 addresses only. Omitted `hostIP`
  is normalized to the IPv4 wildcard `0.0.0.0` (recorded as
  `hostIPSource: 'omitted-wildcard'`). Explicit `0.0.0.0` is treated as the
  IPv4 wildcard (`hostIPSource: 'explicit'`). A wildcard overlaps with any
  canonical specific IPv4 address (`overlapKind: 'wildcard-overlap'`), while
  identical normalized addresses overlap as `exact-address`. Distinct specific
  IPv4 addresses do not collide.
- Unsupported address families (such as IPv6 literals or IPv4-mapped IPv6) and
  ambiguous forms (such as leading zeros, padded whitespace, hostnames, CIDR
  notation, or out-of-range octets) are recorded as `unsupported-host-ip` or
  `ambiguous-host-ip` diagnostics and keep the result `inconclusive`.
- Unordered pairs of active declarations within the same Pod document are
  checked, covering both cross-container overlaps and duplicate pairs within one
  container. Each collision attributes both declarations (`container`,
  `portIndex`, `hostPort`, `protocol`, `hostIP`, `hostIPSource`) and the
  enclosing document (`templatePath`, `documentIndex`, `workload`).
- Unrelated workload templates (such as `Deployment`, `Service`, or other
  non-`v1`/`Pod` documents) are ignored. No cross-pod scheduling claims are
  made.

## Provenance, bounds, and determinism

- Inputs are delegated through `projectHelmRenderInventory`, preserving its
  chart identity, render revision, completeness, and validation envelope
  checks. Mismatched provenance envelopes are rejected.
- When `completeness` is `incomplete` or `failed`, no collisions are emitted,
  `status` is `inconclusive`, and overall `evidenceLevel` is `null`.
- Overall `evidenceLevel` is `static_tool` only when render completeness is
  `complete` and no inconclusive diagnostics exist. Individual confirmed
  collisions carry `evidenceLevel: 'static_tool'` (from the bound render), and
  `evidenceCeiling` is always `static_tool`.
- Inputs are bounded to 10,000 documents, containers, port entries, and emitted
  collisions, with strict type, integer-range, path, and identifier validation.
- Pod documents, containers, and diagnostics are sorted deterministically by
  code unit and index before output.

## Limits and assumptions

- This helper is offline only: it does not run Helm, inspect raw YAML bodies,
  verify cluster admission or scheduling behavior, or assume init container
  hostPort semantics.
- Package exports, execution wiring, UI, and policy are unchanged.
