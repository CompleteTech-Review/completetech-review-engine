# HPA minimum capacity fit

`compareHpaMinimumCapacityFit` compares caller supplied base and head snapshots of
`autoscaling/v2` HPA target identities and workload effective per-pod requests with
explicit namespace CPU and memory budgets. It sums each uniquely owned workload's
per-pod requests multiplied by its explicit `minReplicas`. CPU is normalized to
integer millicores and memory to integer bytes before aggregation. Kubernetes decimal
and binary quantity suffixes are supported when they resolve exactly to those units.

A namespace is inconclusive when either inventory is incomplete, a target is
unresolved, two HPAs own the same target, a target is duplicated, a minimum replica
count is missing or invalid, or any relevant workload lacks a known effective CPU or
memory request. The comparator does not apply default namespaces, default HPA
minimums, or infer requests. It reports a resource finding only when that resource
was at or below budget in base and exceeds it in head; findings include the head
workloads, their request locations, and the owning HPA source locations. Results are deterministic, versioned, and
capped at `model_inferred`.

Inputs are bounded to 100 budgets, 100 workloads and 100 HPAs per snapshot, with
bounded identifiers, file paths, and quantity strings. Callers are responsible for
providing complete, correctly bound offline inventories, effective requests that
reflect the workload's actual pod template, and budgets for the intended namespace.
This helper does not query a cluster, observe live replicas, account for scheduling,
node capacity, overhead, limit ranges, quota admission, or predict scaling. Its
result is a manifest-derived minimum-demand comparison and is not runtime or
scheduling evidence.
