# Helm selector regressions

`compareHelmSelectorRegressions` compares caller-decoded observations for
Deployments, DaemonSets, and StatefulSets against the resource identities in two
`helm-render-inventory` projections. It reports selector keys whose required
`matchLabels` no longer match the workload's own pod template labels. Additional
template labels are harmless. A mismatch already present for the same resource
and selector key in the earlier render is not reported again.

Both render contexts must match and both inventories must be complete. Resource
identity includes API version, kind, name, and namespace; template path and
document index remain available as source references. Selector expressions are
not evaluated and are reported as unassessed. A missing workload observation is
also explicitly unassessed. Duplicate resource identities or duplicate
observations are rejected as invalid normalized input.

The comparison returns resource identity, selector keys, and source references;
it does not return manifest label values. This is a local structural comparison
of caller-decoded data. It does not execute Helm, access a cluster, or provide
runtime evidence about deployed workloads.
