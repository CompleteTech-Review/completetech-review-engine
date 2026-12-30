# Offline Helm volume reference validation

`validateHelmVolumeReferences` inspects caller-decoded Kubernetes manifest documents
from an offline Helm render and reports dangling pod volume mounts at the
`static_tool` evidence level. It never executes Helm, contacts a cluster, reads
the filesystem, or establishes that a render occurred.

## Supported subset

Only the following resource kinds and API versions are inspected:

- `v1` `Pod` (`spec`)
- `apps/v1` `Deployment`, `ReplicaSet`, `DaemonSet`, `StatefulSet` (`spec.template.spec`)
- `batch/v1` `Job` (`spec.template.spec`)
- `batch/v1` `CronJob` (`spec.jobTemplate.spec.template.spec`)

Within each supported pod specification, the validator inspects ordinary
`containers` and `initContainers` and resolves every `volumeMounts[].name`
strictly against `volumes[].name` declared in that same pod specification. A
similarly named volume in another document or workload does not satisfy a mount.

Each `dangling-volume-mount` finding retains the chart name and version, render
revision, template path, document index, resource identity (`apiVersion`, `kind`,
`name`, optional `namespace`), container location (`group`, `index`, optional
`name`), `mountName`, and validated `mountPath` when present.

Supported volume source keys are `configMap`, `csi`, `downwardAPI`, `emptyDir`,
`ephemeral`, `hostPath`, `nfs`, `persistentVolumeClaim`, `projected`, and
`secret`.

## Conservative handling and limitations

- **Failed and incomplete renders:** `completeness: 'failed'` emits only
  `render-failed` and `completeness: 'incomplete'` emits only `render-incomplete`,
  with no dangling-mount findings.
- **Duplicate volume names:** a duplicate `volumes[].name` inside one pod spec
  emits `duplicate-volume-name` and suppresses definite misses for that pod spec
  while still checking other workloads.
- **Unsupported volume sources:** a volume entry without exactly one supported
  object source emits `unsupported-volume-source`, but its declared name still
  prevents false dangling-mount findings.
- **StatefulSet generated claims:** for `apps/v1` `StatefulSet`, mount names
  matching `spec.volumeClaimTemplates[].metadata.name` are excluded with a
  `statefulset-claim-excluded` diagnostic rather than reported as dangling.
- **Malformed pod specs and mounts:** non-array or malformed `volumes`,
  `containers`, `initContainers`, `volumeMounts`, or `volumeClaimTemplates` emit
  conservative diagnostics (`malformed-pod-spec` or `unsupported-volume-mount`).
- **Ephemeral containers, CRDs, and admission mutations:** not inspected.
- **Bounds:** enforces `HELM_VOLUME_LIMITS` (10,000 templates, 10,000 total
  documents, 512 volumes per pod, 256 containers per pod group, 256 mounts per
  container, 256 StatefulSet claim templates, 10,000 findings, and 10,000
  diagnostics). Exceeding top-level input limits throws; exceeding per-pod
  traversal limits emits `traversal-limit-exceeded` and suppresses definite misses
  for that scope. Exceeding either output limit throws `resource limit` instead
  of returning a truncated list.
- **Evidence ceiling:** all findings and diagnostics are capped at `static_tool`.
  Arbitrary caller fields (such as container env values or raw manifest bodies)
  are not copied into the output.
