# HPA maximum capacity fit

`compareHpaMaximumCapacityFit` compares caller supplied base and head snapshots of
`autoscaling/v2` HPA target identities and workload effective per-pod requests with
explicit namespace CPU and memory budgets at explicit `maxReplicas`. It uses the same
namespace scoping, target ownership checks, and exact quantity conventions as
`compareHpaMinimumCapacityFit`: CPU is normalized to integer millicores and memory to
integer bytes before aggregation, and Kubernetes decimal and binary quantity suffixes
are supported when they resolve exactly to those units.

A namespace is inconclusive when either inventory is incomplete, a target is
unresolved, two HPAs own the same target, a target is duplicated, `minReplicas` or
`maxReplicas` is missing or invalid (including `maxReplicas < 1` or
`minReplicas > maxReplicas`), any relevant workload lacks a known effective CPU or
memory request, or aggregate arithmetic overflows safe integer bounds. The comparator
does not apply default namespaces, default HPA bounds, or infer requests.

The comparator distinguishes newly exceeded budgets at maximum scale from demand
already exceeding a budget at minimum scale. Resources whose head aggregate at
`minReplicas` already exceeds budget are recorded in `alreadyExceededAtMin` and are
not emitted in `findings`. A resource is emitted in `findings` only when head fits
at `minReplicas`, base fit at `maxReplicas`, and head exceeds budget at `maxReplicas`.
Findings include the head workloads, their request locations, and the owning HPA
source locations. Results are deterministic, versioned, and capped at
`model_inferred`.

Inputs are bounded to 100 budgets, 100 workloads and 100 HPAs per snapshot, with
bounded identifiers, file paths, and quantity strings. This helper does not query a
cluster, observe live replicas, assume scaling will occur, or claim a quota admission
failure, node capacity shortage, scheduling result, or overhead accounting. Its
result is a manifest-derived maximum-potential demand comparison and is not runtime
or scheduling evidence.
