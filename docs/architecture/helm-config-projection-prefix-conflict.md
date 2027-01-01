# Offline Helm projected ConfigMap/Secret prefix conflict detection

`checkHelmConfigProjectionPrefixConflicts` compares normalized `baseline` and
`candidate` workload projected-volume declarations for a Helm chart render and
detects newly incompatible file-versus-directory prefix conflicts between
ConfigMap and Secret sources inside one projected volume.

This helper is internal to `@ctr/evidence` and is not re-exported from
`packages/evidence/src/index.ts`.

## Supported workload templates

It reuses `SUPPORTED_CONFIG_KEY_PATH_WORKLOADS` from
`helm-config-key-path-conflicts.ts`:

- `v1/Pod`
- `apps/v1/Deployment`
- `apps/v1/ReplicaSet`
- `apps/v1/DaemonSet`
- `apps/v1/StatefulSet`
- `batch/v1/Job`
- `batch/v1/CronJob`

Any other `(apiVersion, kind)` emits an `unsupported-workload-template`
diagnostic without generating conflict findings.

## Scope and classification

Volume scope is local to each pod specification and `volumeName`. Repeated
paths in separate volumes or separate workloads do not collide.

Only cross-kind pairs (`projectedConfigMap` paired with `projectedSecret`) in
the same projected volume are compared. Same-kind pairs (ConfigMap/ConfigMap or
Secret/Secret) are out of scope for this check.

Relative paths are split into `/` segments after strict validation. Two paths
conflict when one segment list is a strict prefix of the other, so a file at
`settings` conflicts with `settings/app` (and all nested descendants such as
`settings/sub/c`), but not with `settings-old/app`. Detection is symmetric with
respect to source order.

Conflicts are keyed by semantic identity (`apiVersion`, `kind`, `namespace`,
`name`, `volumeName`, `filePath`, `descendantPath`, and both source kinds and
object names) so reordering sources does not turn a preexisting conflict into a
resolved plus newly introduced pair.

- `findings` (`projected-config-secret-prefix-conflict`, `change: 'introduced'`):
  cross-kind prefix conflicts introduced in `candidate`.
- `preexistingFindings` (`change: 'preexisting'`): present in both `baseline`
  and `candidate`.
- `resolvedFindings` (`change: 'resolved'`): formerly conflicting projections
  present in `baseline` and removed in `candidate`.
- `equalPathOverlaps` (`projected-config-secret-equal-path`): equal cross-kind
  paths in `candidate`, tagged `classification: 'equal-path-handled-separately'`
  to distinguish them from prefix conflicts.
- `missingItemInventories` (`missing-item-inventory`): sources with omitted or
  empty `items`. No conflict is inferred without an explicit item inventory.
- `diagnostics`:
  - `render-unavailable`: returned when `baseline` or `candidate` completeness
    is `incomplete` or `failed`.
  - `unsupported-workload-template`: workload kind is outside the supported
    subset.
  - `duplicate-volume-name`: repeated `volumeName` inside one pod spec.
  - `unsupported-item-path`: item `path` is omitted or fails relative path
    validation (raw invalid path strings are never echoed).
  - `output-truncated`: output exceeded configured bounds after deterministic
    sorting.

## Input and privacy boundaries

Inputs reject value-bearing fields (`data`, `binaryData`, `stringData`, `value`,
`values`, `secretData`, `secretValue`, `secretValues`), duplicate
`(templatePath, documentIndex)` locations within a snapshot, non-`projected`
volumes, invalid source kinds, and duplicate `sourceIndex` values within a
volume.

## Limits

- `maxWorkloads`: 10,000
- `maxVolumesPerWorkload`: 200
- `maxSourcesPerVolume`: 100
- `maxItemsPerSource`: 500
- `maxTotalItems`: 50,000
- `maxFindings`: 10,000 (across `findings`, `preexistingFindings`, and `resolvedFindings`)
- `maxDiagnostics`: 10,000

## Limitations and evidence ceiling

Every finding, diagnostic, and the top-level `evidenceCeiling` are capped at
`static_tool`. The helper runs strictly offline on caller-supplied normalized
fixtures. It does not execute Helm, read ConfigMap or Secret values, resolve
cluster state, or predict actual runtime mount outcomes.
