# HPA namespace pod-count fit

`compareHpaNamespacePodCountFit` compares caller-supplied base and head snapshots of
`autoscaling/v2` HPA target identities against explicit namespace pod-count quotas and
explicit non-target pod reservations. It reuses the workload resolution and target
identity conventions from `hpa-minimum-capacity-fit` while counting only pod slots,
catching namespaces that newly exceed their pod-count quota even when CPU and memory
requests remain within budget.

Each workload in a compared namespace must be explicitly modeled with
`podsPerReplica: 1`. Each owning HPA contributes its explicit integer `minReplicas` to
the namespace demand. A namespace's reservation is read from the snapshot's
`reservations` list when present for that namespace, or otherwise from the quota's
optional `reservedPods` fallback. Arithmetic uses `BigInt` before validating that
totals stay within `Number.MAX_SAFE_INTEGER`.

A namespace is inconclusive when either snapshot is incomplete, a reservation is
missing, a workload identity is duplicated, any workload in the namespace is not
explicitly modeled as `podsPerReplica: 1`, an HPA target is missing, two controllers
target the same workload, a `minReplicas` value is missing or invalid, or aggregate
demand or total pods exceed `Number.MAX_SAFE_INTEGER`.

Findings are emitted only when a namespace was within quota in base
(`demandBefore + reservedBefore <= quota`) and exceeds quota in head
(`demandAfter + reservedAfter > quota`). Findings include per-target contributions,
source locations, `remainingSlots`, and `missingSlots`. Diagnostics are deterministically
ordered, versioned, and capped at `model_inferred` (ScaleArchitect Tier 0).

## Limits

Inputs are bounded to 100 quotas, 100 workloads, 100 HPAs, and 100 reservation entries
per snapshot, with bounded identifiers and file paths. This helper is internal to
`packages/evidence/src/hpa-namespace-pod-count-fit.ts` and does not change package
exports or live execution. It does not query a cluster, observe live pod counts, infer
scheduling success, account for node capacity, DaemonSets, Jobs, InitContainers,
terminating pods, surge pods, or runtime quota admission. Callers must supply
complete, accurate offline inventories and explicit reservations for the intended
namespaces.
