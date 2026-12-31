# Offline Helm pod RuntimeClass link validation

`validateHelmPodRuntimeClassLinks` checks `runtimeClassName` references in
caller-decoded Kubernetes manifest documents from an offline Helm render against
rendered and caller-supplied external cluster-scoped `RuntimeClass` inventories.
All outputs are capped at the `static_tool` evidence level. It never executes
Helm, contacts a cluster, reads the filesystem, or makes assumptions about node
availability or runtime handlers.

## Supported subset

Only the following pod and workload templates are inspected, matching
`helm-volume-references.ts`:

- `v1` `Pod` (`spec`)
- `apps/v1` `Deployment`, `ReplicaSet`, `DaemonSet`, `StatefulSet`
  (`spec.template.spec`)
- `batch/v1` `Job` (`spec.template.spec`)
- `batch/v1` `CronJob` (`spec.jobTemplate.spec.template.spec`)

Only cluster-scoped `node.k8s.io/v1` `RuntimeClass` documents without
`metadata.namespace` populate the rendered `RuntimeClass` inventory. Unrelated
resources (such as namespaced `ConfigMap`s or other API versions) cannot satisfy
a `runtimeClassName` link.

## Resolution rules and conservative handling

- **Omitted default:** an omitted `runtimeClassName` emits
  `omitted-default-runtime-class` and is never reported as missing.
- **Rendered vs external classes:** a unique match in the rendered inventory
  emits `rendered-runtime-class`; a unique match in `externalRuntimeClasses`
  emits `external-runtime-class`.
- **Missing class requires both inventories to be complete:**
  `missing-runtime-class` is emitted in `findings` only when
  `completeness === 'complete'` and the external inventory is supplied with
  `externalInventoryCompleteness` equal to `'complete'` (or omitted alongside
  `externalRuntimeClasses`). When the external inventory is absent or marked
  `'incomplete'`, an unmatched reference emits `unresolved-runtime-class`
  instead.
- **Failed and incomplete renders:** `completeness: 'failed'` emits only
  `render-failed` and `completeness: 'incomplete'` emits only
  `render-incomplete`, with no `missing-runtime-class` findings.
- **Conflicting definitions:** duplicate rendered `RuntimeClass` documents,
  duplicate entries in `externalRuntimeClasses`, or names defined in both
  inventories emit `conflicting-runtime-class` (with `conflictSource` set to
  `'rendered'`, `'external'`, or `'both'`) and suppress `missing-runtime-class`
  findings for that name.
- **Malformed inputs and definitions:** a `node.k8s.io/v1` `RuntimeClass` with
  `metadata.namespace` set or an invalid name emits
  `malformed-runtime-class-definition` and cannot satisfy a link. Non-string or
  invalid `runtimeClassName` values emit `malformed-runtime-class-reference`.
  Malformed workload `spec` chains emit `malformed-pod-spec`.
- **Output minimalism:** results retain only chart identity, render revision,
  template path, document index, resource identity (`apiVersion`, `kind`,
  `name`, optional `namespace`), `podSpecPath`, and validated
  `runtimeClassName`. Arbitrary fields such as handlers, overhead, annotations,
  or container environment variables are never copied.
- **Deterministic sorting and bounds:** `findings` and `diagnostics` are sorted
  deterministically. `HELM_RUNTIME_CLASS_LIMITS` bounds templates (10,000),
  total documents (10,000), external entries (10,000), findings (10,000), and
  diagnostics (10,000). Top-level input violations throw
  `invalid normalized input`; output overflow throws `resource limit`.

## Limitations

- Does not contact Kubernetes, validate handler availability on nodes, evaluate
  `scheduling` node selectors or tolerations, or model admission mutations.
- Does not inspect CRDs, ephemeral containers, or `node.k8s.io/v1beta1`
  `RuntimeClass` manifests.
- Remains an internal, unexported helper until explicitly wired into shared
  exports or the runtime pipeline.
