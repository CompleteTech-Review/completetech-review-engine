# Offline Helm pod host alias conflicts

`findHelmPodHostAliasConflicts` compares caller-decoded base and head render inventories. Within each Pod, Deployment, ReplicaSet, DaemonSet, StatefulSet, Job or CronJob pod specification, it groups normalized hostnames by address family and reports a hostname only when the head maps it to multiple distinct addresses and that same pod resource did not already have a conflict in the base. Findings include each contributing template path, document index, alias index and hostname index. Equal duplicate entries collapse to one address; IPv4 and IPv6 mappings are assessed separately. Different workloads remain independent even when they share a namespace and hostname.

The caller is responsible for Helm rendering, complete inventory construction, effective namespaces and canonical hostname and address normalization. Unresolved template values and malformed host alias declarations produce static tool diagnostics. Incomplete or failed renders are inconclusive and do not produce findings. The analysis does not run Helm, resolve DNS, consult Kubernetes, or claim how a resolver handles `/etc/hosts`; it detects only competing declarations in supplied pod specifications.

Rollback is to remove this internal evidence helper, its focused test, this note and its changeset. No public export or tool registration is added.
