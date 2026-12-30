# Offline Helm ServiceAccount link review

`reviewHelmServiceAccountLinks` checks normalized, explicit pod
`serviceAccountName` references against a projected Helm render inventory. The
caller supplies those normalized references by template path and document index;
the projection deliberately retains resource identities and source coordinates,
not manifest bodies. Deployment, StatefulSet, DaemonSet, ReplicaSet and CronJob
pod templates are eligible. An omitted name means the Kubernetes default and is
not reported.

Matching uses the exact account name and effective namespace. A resource's
explicit namespace takes precedence; otherwise the caller supplied effective
namespace is used. Rendered ServiceAccounts and an optional trusted external
account inventory are matched on that pair. A matching external identity is
reported as external. An account absent from a complete render is reported
absent only when the caller supplied an external inventory; without that
inventory, its external availability is unresolved. Failed and incomplete
renders always produce unresolved links and never imply absence.

Each link carries the chart identity, workload identity, template path,
document index and `static_tool` evidence level. Duplicate rendered resource
identities, duplicate external identities, duplicate workload source entries,
and references to non-workload or missing documents are rejected. This offline
helper does not run Helm, inspect token contents, change permissions, connect to
Kubernetes or infer cluster state. The caller is responsible for trusted
normalization and for the completeness and scope of any external account list.
