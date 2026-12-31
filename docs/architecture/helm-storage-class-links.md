# Offline Helm StorageClass link review

`reviewHelmStorageClassLinks` checks normalized `storageClassName` references in
rendered `PersistentVolumeClaim` (`v1`) and `StatefulSet` (`apps/v1`)
`volumeClaimTemplates` against a projected Helm render inventory from
`projectHelmRenderInventory`. The caller supplies normalized claim observations
joined by template path and document index, following the
`helm-service-account-links` conventions.

Three reference states stay distinct in the diagnostics:

- Omitted `storageClassName` (`undefined`): reported as `storage-class-omitted`
  with `storageClassName: null`. Default provisioning is never inferred.
- Explicit empty string (`""`): reported as `storage-class-empty` with
  `storageClassName: ""`. It is never looked up in a StorageClass inventory.
- Named reference: resolved by cluster-scoped name against rendered
  `storage.k8s.io/v1` `StorageClass` resources with no `namespace` and an
  optional trusted `externalStorageClasses` inventory.

Namespaced `StorageClass` impostors and non-`storage.k8s.io/v1` custom resources
are ignored during resolution. Missing named targets are reported as
`storage-class-absent` only when the render inventory is `complete` and the
caller supplied `externalStorageClasses`. Incomplete and failed renders always
report named references as `storage-class-unresolved`, and complete renders
without `externalStorageClasses` also report missing named targets as
`storage-class-unresolved`.

Each diagnostic carries the chart identity, owning resource identity, claim
identity, `storageClassName`, template path, document index, and `static_tool`
evidence level. Diagnostics are sorted deterministically by template path,
document index, and claim name. Duplicate rendered resource identities,
duplicate rendered source coordinates, duplicate external class names, duplicate
claim observations, and references to missing or ineligible documents are
rejected. This offline helper does not run Helm, consult a cluster, or infer
default storage provisioning.
