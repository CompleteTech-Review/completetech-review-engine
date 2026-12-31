# Offline Helm ConfigMap key-to-path conflict detection

`checkHelmConfigKeyPathConflicts` inspects normalized workload volume
declarations for a single chart render and detects distinct ConfigMap keys
explicitly mapped to the same relative file path within one volume.

This helper is internal to `@ctr/evidence` and is not re-exported from
`packages/evidence/src/index.ts`.

## Supported workload templates

Only these pod-template workload kinds are inspected:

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

Volume scope is strictly local to each pod specification and each `volumeName`.
Same filenames in different relative directories (for example `dir-a/app.conf`
and `dir-b/app.conf`) do not collide. Repeated mappings of the identical key to
the same path within a single source are deduplicated.

- `conflicts` (`configmap-key-path-conflict`): two or more distinct keys from
  one ConfigMap source mapped to the same relative path (`scope` is
  `direct-volume` or `projected-source`).
- `projectedSourceOverlaps` (`projected-configmap-path-overlap`): the same
  relative path mapped by two explicitly ordered ConfigMap sources inside one
  projected volume. Both source positions (`firstSource`, `secondSource`, sorted
  by `sourceIndex`) are reported with `classification: 'overlap-not-render-failure'`
  to distinguish projected source overlap from a proven render failure.
- `unfilteredSources` (`unfiltered-configmap-source`): sources with omitted or
  empty `items`. Because ConfigMap keys and values are not read, no conflict is
  inferred for unfiltered mounts.
- `diagnostics`:
  - `render-unavailable`: returned when `completeness` is `incomplete` or `failed`.
  - `unsupported-workload-template`: workload kind is outside the supported subset.
  - `duplicate-volume-name`: repeated `volumeName` inside one pod specification.
  - `unsupported-item-path`: item `path` is omitted or fails relative path
    validation (raw invalid path strings are not echoed).
  - `output-truncated`: output exceeded configured bounds after deterministic sorting.

## Input and privacy boundaries

Following `helm-volume-key-coverage.ts`, inputs reject:

- Configuration values (`data`, `binaryData`, `stringData`, `value`, `values`).
- Secrets (`secret`, `secretName`).
- Duplicate `(templatePath, documentIndex)` locations across workloads.
- Direct `configMap` volumes with anything other than a single `configMap`
  source at `sourceIndex: 0`.
- Projected volumes with non-`projectedConfigMap` sources or duplicate
  `sourceIndex` values.

## Limits

- `maxWorkloads`: 10,000
- `maxVolumesPerWorkload`: 200
- `maxSourcesPerVolume`: 100
- `maxItemsPerSource`: 500
- `maxTotalItems`: 50,000
- `maxFindings`: 10,000 (across `conflicts` and `projectedSourceOverlaps`)
- `maxDiagnostics`: 10,000

## Limitations and evidence ceiling

Every finding, diagnostic and the top-level `evidenceCeiling` are capped at
`static_tool`. The helper runs strictly offline on caller-supplied normalized
data. It does not execute Helm, read ConfigMap values, inspect Secrets, resolve
cluster state, verify which source wins at runtime, or claim a proven render or
mount failure.
