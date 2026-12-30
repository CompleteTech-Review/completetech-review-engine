# Offline Helm container volume mount path collision review

`reviewHelmContainerVolumeMounts` reviews normalized volume mount observations
from an offline Helm render and identifies exact canonical absolute mount path
collisions within a single container at the `static_tool` evidence level. It is
internal to `packages/evidence/src/helm-init-volume-mounts.ts`, does not modify
existing volume reference checks, never reads mounted content, never invokes
Helm, and never contacts a Kubernetes cluster.

## Supported subset

- **Grouping key:** observations are grouped by workload (`apiVersion`, `kind`,
  `name`), optional `namespace` (unnamed is kept distinct from named
  namespaces), container `kind` (`container` or `initContainer`), and container
  `name`.
- **Collision rule:** a `volume-mount-path-collision` finding is emitted when
  two or more distinct `volumeName` values are assigned to the exact same
  canonical absolute `mountPath` within the same container group. Every
  colliding volume name and all of its source locations (`templatePath`,
  `documentIndex`, optional `mountIndex`) are preserved in deterministic sorted
  order.
- **Separation guarantees:**
  - Regular `container` and `initContainer` entries are always evaluated
    separately, even when they share a name.
  - Sibling containers in the same workload may mount different volumes at the
    same absolute path without colliding.
  - Different workloads or namespaces are evaluated independently.
  - Nested paths (for example `/` vs `/data` vs `/data/sub`) and prefix-similar
    paths (`/data` vs `/data2`) are distinct and do not collide.
  - Exact duplicate observations are deduplicated and counted in
    `duplicateObservationCount`; repeated mounts of the same `volumeName` at the
    same path are not reported as collisions.

## Conservative handling and limitations

- **Dynamic and noncanonical paths:** mount paths containing template or
  variable expressions (`{{`, `}}`, `${`, `$(`, `$`) are left uncertain as
  `dynamic-mount-path`. Relative paths, paths with backslashes or control
  whitespace, trailing slashes (other than `/`), repeated slashes (`//`), and
  `.` or `..` segments are left uncertain as `noncanonical-mount-path`. They are
  not normalized or collapsed into canonical paths. When any uncertain mount is
  present, `status` is `'inconclusive'`.
- **Incomplete and failed renders:** `completeness: 'incomplete'` and
  `completeness: 'failed'` return `status: 'inconclusive'` with a
  `render-unavailable` diagnostic and no collision findings.
- **No content inspection:** observations containing forbidden content keys
  (`data`, `binaryData`, `stringData`, `content`, `contents`, `value`, `values`,
  `secret`, `secretData`) are rejected with `invalid normalized input`.
- **Bounds:** enforces `HELM_INIT_VOLUME_MOUNT_LIMITS` (10,000 observations,
  groups, collisions, uncertain mounts, and diagnostics; 512-character paths;
  256-character identifiers). Exceeding input limits throws
  `invalid normalized input`; exceeding output limits throws `resource limit`
  instead of silently truncating results.
- **Evidence ceiling:** all findings, uncertain mounts, and diagnostics are
  capped at `static_tool`.
- **Not covered:** `subPath` overlap semantics, ephemeral containers, symlink
  resolution at runtime, and live cluster admission mutations.
