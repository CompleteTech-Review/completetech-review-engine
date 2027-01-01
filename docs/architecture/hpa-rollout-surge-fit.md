# HPA rollout surge fit

`compareHpaRolloutSurgeFit` is an internal, offline comparator for a complete
namespace workload inventory, explicit CPU and memory budgets, and the deployments
that are concurrently rolling. Each inventory workload supplies its current steady
replica count and effective per-pod requests. Each selected deployment supplies
`maxSurge` as a nonnegative integer pod count or a percentage string from `0%` to
`100%`. Percentage surge is rounded up independently for every deployment, then
added to steady demand. This preserves Kubernetes' per-deployment rounding when
several small rollouts run together.

A finding is emitted only when steady demand fits its namespace budget and the
explicit rollout surge exceeds that budget. Findings and diagnostics are ordered
deterministically, and evidence is capped at `model_inferred`. Duplicate workloads,
unknown requests, invalid rollout declarations, overflow, or incomplete inventories
are rejected or marked inconclusive. Inputs are bounded to 100 budgets, workloads,
and rolling deployments, with bounded names, paths, and quantity strings.

The supported subset models resource requests for the supplied replica counts and
maxSurge values. Callers must provide the full relevant inventory and explicitly
identify concurrent rollouts. The comparator does not infer rollout concurrency,
include terminating pods, predict scheduling, contact a cluster, execute a sandbox,
or change policy. It is not live integration or scheduling evidence.
