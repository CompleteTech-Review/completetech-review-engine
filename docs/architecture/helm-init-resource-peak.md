# Offline Helm init container effective resource peak comparison

`compareHelmInitResourcePeaks` compares rendered Pod template effective CPU and
memory requests across two offline Helm revisions, accounting for sequential
ordinary init containers. It is internal to
`packages/evidence/src/helm-init-resource-peak.ts`, does not modify package
exports, never invokes Helm, and never contacts a Kubernetes cluster.

## Supported subset

- **Independent resource peaks:** CPU and memory are each evaluated separately as
  `max(sum(regular containers), max(ordinary init containers))`.
- **Exact normalized quantities:** quantities are parsed and compared with
  `BigInt` rational arithmetic (no floating-point rounding). Equivalent units
  such as `500m` vs `0.5`, `1000m` vs `1`, and `1024Mi` vs `1Gi` normalize to
  the same value; decimal SI memory units (`1000M`, `1G`) remain distinct from
  binary IEC units (`1Gi`).
- **Leader and contributor attribution:** each complete evaluation reports
  `leader` (`'regular'`, `'init'`, or `'tie'`) and the contributing containers.
  When an init container edit raises the effective peak while the regular
  container request sum is unchanged, the comparison emits an `init-peak-raised`
  finding naming the leading init containers (and whether the regular container
  request map itself is unchanged).
- **Multiple workloads:** workloads are keyed by `apiVersion`, `kind`, optional
  `namespace` (unnamed distinct from named), and `name`, and are returned in
  deterministic sorted order.

## Conservative handling and limitations

- **Explicit requests only:** scope is restricted to explicit `requests.cpu` and
  `requests.memory`. Pod `overhead`, `limits`, LimitRange defaults, and
  mutating admission defaults are excluded. Inputs carrying forbidden keys
  (`overhead`, `limit`, `limits`, `data`, `binaryData`, `stringData`, `content`,
  `contents`, `value`, `values`, `secret`, `secretData`) are rejected with
  `invalid normalized input`.
- **Incomplete explicit requests:** if any container or ordinary init container
  omits an explicit request for CPU or memory, that resource evaluation is
  marked `inconclusive` with an `incomplete-requests` diagnostic instead of
  defaulting to zero.
- **Restartable init containers:** init containers with
  `restartPolicy: 'Always'` are outside the sequential ordinary init container
  subset. Affected workloads are marked `inconclusive` with a
  `restartable-init-unsupported` diagnostic and produce no peak-change findings.
- **Incomplete or failed renders:** when either revision has `completeness`
  other than `'complete'`, the result returns `status: 'inconclusive'` with
  `render-unavailable` diagnostics and no peak-change findings.
- **Bounds:** enforces `HELM_INIT_RESOURCE_PEAK_LIMITS` (2,000 workloads per
  revision, 256 containers per list, 10,000 findings, 10,000 diagnostics,
  256-character identifiers, 512-character template paths, 64-character
  quantities, exponent magnitude 18). Exceeding input limits throws
  `invalid normalized input`; exceeding output limits throws `resource limit`.
- **Evidence ceiling:** every finding, diagnostic, and top-level result is
  capped at `static_tool`. The helper makes no scheduling, node-fit, or runtime
  predictions.
