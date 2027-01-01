# Helm projected volume subPath evidence

`inspectHelmContainerVolumeSubpaths` checks rendered Pod, Deployment, ReplicaSet,
DaemonSet, StatefulSet, Job and CronJob documents for literal `volumeMounts[].subPath`
values that do not select a file or directory in an explicitly item-mapped projected
ConfigMap or Secret volume. It binds the per-document mount and volume inputs to
`projectHelmRenderInventory` source locations and workload identities. Volume names
are resolved only inside their owning workload document.

The caller supplies normalized, complete mount and volume inventories for every
rendered Pod workload. Each projected ConfigMap or Secret source must state whether
its item inventory is complete. An omitted item `path` means the item key, as in the
Kubernetes projection. A subPath is considered present when it exactly matches an
item path or is a directory prefix of one. A key mapped to a different path does not
make the key itself present. Dynamic `subPathExpr` values are not evaluated.

The check accepts only path and key names. It never reads ConfigMap or Secret values,
resolves a filesystem, executes Helm, or contacts a cluster. Missing-path findings
are bounded static locations and describe rendered configuration evidence only; they
do not claim that Kubernetes rejected or failed a mount. Incomplete renders,
unavailable document inventories and unavailable projected item inventories remain
inconclusive and suppress absence claims where required.

Input assumptions: the caller has decoded the rendered documents faithfully, has
included every container and init-container mount, volume and projected item, and
marks inventories unavailable when it cannot establish that completeness. The
checker does not validate Kubernetes server behavior, projected volume update timing,
permissions, or filesystem state.
