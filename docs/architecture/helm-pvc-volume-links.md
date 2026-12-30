# Offline Helm PVC volume links

`validateHelmPvcVolumeLinks` links `persistentVolumeClaim.claimName` references in
caller-decoded Pod and workload template documents to a bounded inventory of
rendered `v1` `PersistentVolumeClaim` documents. A match uses the exact normalized
namespace and claim name; an omitted namespace is normalized to Kubernetes'
`default` namespace. Every missing-claim observation identifies its workload,
volume, template path and document index. Repeated volume references remain
separate observations.

The caller supplies `claimCoverage.complete` and
`claimCoverage.includesExternalResources`. The helper reports an absent claim
only when both are true. The caller must establish that the inventory covers all
relevant rendered and externally supplied claims; render completeness by itself
does not establish that scope. Otherwise the helper emits
`claim-coverage-incomplete` and suppresses missing-claim findings. Duplicate PVC
inventory identities are ambiguous and suppress findings for that identity.

StatefulSet volume claim templates are reported as
`statefulset-generated-claim`, because the corresponding PVCs are created from
the template at runtime and need not appear in rendered resources. A StatefulSet
generated claim is not reported absent. The helper inspects only Pod, Deployment,
ReplicaSet, DaemonSet, StatefulSet, Job and CronJob pod specifications, with
bounded template, document, inventory and per-workload volume counts.

This is a static observation capped at `static_tool`. It does not parse Helm
templates, execute Helm, contact Kubernetes, establish that the caller's render
or coverage assertion is trustworthy, or infer storage availability, binding,
capacity or runtime state. Malformed references are skipped with a diagnostic;
arbitrary manifest fields are not copied to results. The helper remains internal
to `@ctr/evidence` and is not re-exported from the package entry point.
