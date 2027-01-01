# Offline Helm container mount shadows

`compareHelmContainerMountShadow` is internal to `@ctr/evidence`. It compares
two caller-normalized render inventories. For example, a volume mounted at
`/config` projects `tls/client.crt`, `tls/private/client.key` and
`tls-old/ca.crt`. Adding a mount at `/config/tls` produces two
`projected-file-shadowed` findings. The file under `tls-old` stays visible.

## Inventory contract

Supply `before` and `after` with chart name and version, render revision,
completeness and workloads. Supply `renderContext.before` and
`renderContext.after` identifying the comparable render inputs. Chart names
must match. Versions, revisions, template paths and document indexes may change.
Different contexts yield `incomparable-render-context`. Incomplete or failed
renders yield `render-unavailable`. Both cases are inconclusive with no findings.

Each workload carries its API version, kind, name, optional namespace, source
(template path and document index), volumes and containers. Each container
carries its kind (`container` or `initContainer`), name and mounts. All identity
fields match exactly. An omitted namespace is distinct from `default`.

- A volume declares its name in `volumeName`. Its `files` list contains only
  explicitly named relative paths with a zero-based source index (zero for
  direct projections), item index and optional key name. These positions
  locate the declaration in the workload document.
- Supply `files: []` for a known empty projection inventory. Omit `files` for
  unknown coverage, including unenumerated all-key projections. This produces
  `projection-unavailable` and prevents inferring files from that volume.
  Its known mount destination can still obscure another volume's files.
- A mount identifies the local volume, absolute `mountPath` and zero-based
  `mountIndex`. A literal relative `subPath` selects a subtree. A single file
  mounted by `subPath` lands at the mount root and has no nested destinations.
  A `subPathExpr` produces `dynamic-sub-path`. Expressions are never expanded
  or returned. Comparisons involving that mount are withheld. Unrelated
  findings are retained, with overall status `inconclusive` for either
  diagnostic.

## Comparison

The original volume name, mount path, literal subPath, relative file path and
optional key must survive in the same workload and container. Source positions
may move. The helper checks complete path segments strictly below the original
mount through the file itself. An existing nested mount anywhere on that route
excludes the original projection from comparison. A mount at the file path
counts, as does a mount at an intervening directory.

Each finding identifies the first new mount that hides the file, with volume
name, destination and index in the after document. A deeper mount exposing the
same volume path restores visibility. Findings carry the absolute file path,
workload and container identities, and both document locations, parent mounts
and projection coordinates. The result retains both render identities and sorts
findings and diagnostics independently of input order.

## Bounds and unsupported cases

Each render accepts up to 10,000 workloads, 200 volumes and 200 containers per
workload, 200 mounts per container and 500 files per volume. Each of volumes,
containers, mounts and files is limited to 50,000 per render. Reusing projections
across mounts counts toward 50,000 file comparisons. More than 10,000 findings
or 10,000 diagnostics, or exceeding the comparison budget, raises
`resource limit` without returning partial results.

The helper follows [volume key coverage](helm-volume-key-coverage.md) for
identifier and key formats. Paths are limited to 512 characters each. Use
canonical POSIX paths with letters, digits, dots, underscores and hyphens in
segments. Template and projection paths are relative. Traversal, dot segments,
empty segments, dynamic mount paths and backslashes are rejected. Invalid input
also includes unknown fields, configuration values, Secret objects, duplicate
identities, document coordinates, file paths or positions, unresolved volume
names and duplicate mount paths or indexes within a container.

The caller supplies complete mount lists and resolves any projection conflicts.
This comparison cannot establish key availability, file contents, symlinks,
host paths, admission changes or runtime mount behavior. It excludes ephemeral
containers and infers no files from images or implicit projections. It does
not read mounted data, run Helm, contact a cluster or authenticate inventories.
All findings and diagnostics have the `static_tool` evidence ceiling.
