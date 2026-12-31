# Offline Helm container name conflict check

`findHelmContainerNameConflicts` inspects caller-decoded Kubernetes manifest
documents from an offline Helm render and reports duplicate container names
within each pod template at the `static_tool` evidence level. It never executes
Helm, contacts a cluster, reads the filesystem, or performs general manifest
validation.

## Supported subset

Only the following resource kinds and API versions are inspected (matching
`helm-volume-references`):

- `v1` `Pod` (`spec`)
- `apps/v1` `Deployment`, `ReplicaSet`, `DaemonSet`, `StatefulSet` (`spec.template.spec`)
- `batch/v1` `Job` (`spec.template.spec`)
- `batch/v1` `CronJob` (`spec.jobTemplate.spec.template.spec`)

Within each supported pod specification, the check inspects ordinary
`containers` and `initContainers` and detects duplicate names inside either list
as well as across both lists in the same pod template. Separate pod templates
are never combined even when they share a namespace, chart, or release.

Each `duplicate-container-name` finding retains the chart name and version,
render revision, template path, document index, resource identity (`apiVersion`,
`kind`, `name`, optional `namespace`), `containerName`, and ordered
`occurrences` (`group` and `index`). Entire container definitions are never
copied into the output.

## Conservative handling and exclusions

- **Failed and incomplete renders:** `completeness: 'failed'` emits only
  `render-failed` and `completeness: 'incomplete'` emits only
  `render-incomplete`, with no conflict findings.
- **Malformed container lists and entries:** non-array `containers` or
  `initContainers` emit `malformed-container-list`. Non-object entries emit
  `malformed-container-entry` with `group` and `index`.
- **Invalid or missing container names:** names that are missing, non-string, or
  fail the shared `identifier` pattern emit `invalid-container-name` with
  `group` and `index` without copying the raw value. Full Kubernetes DNS-1123
  label validation is not performed.
- **Exclusions:** `ephemeralContainers`, CRDs, admission mutations, live API
  checks, chart execution, and general manifest validation are excluded.
- **Bounds:** enforces `HELM_CONTAINER_NAME_CONFLICT_LIMITS` (10,000 templates,
  10,000 total documents, 256 containers per pod group, 10,000 findings, and
  10,000 diagnostics). Exceeding top-level input limits throws; exceeding a
  per-pod group limit emits `traversal-limit-exceeded` for that scope while
  still checking other groups and documents. Exceeding either output limit
  throws `resource limit` instead of returning a truncated list.
- **Evidence ceiling:** all findings and diagnostics are capped at `static_tool`.
