# Offline Helm Service selector orphan transitions

`compareHelmServiceSelectorOrphans` compares normalized Service selectors and
pod-template labels against each side's projected Helm render inventory. Each
selector and label set is joined to a rendered document by template path and
document index. A match requires every selector key/value pair to appear on one
workload template in the Service's effective namespace; labels from separate
workloads are never combined. An omitted namespace uses the caller's effective
namespace.

The helper reports a transition only for the same rendered Service document when
the before and after inventories are complete, its nonempty selector matched at
least one known workload before, and it matches no workload after. A replacement
workload with matching labels preserves the match. Selectorless Services and
`ExternalName` Services are ignored. The declared workload list must account for
every rendered Deployment, StatefulSet, DaemonSet, ReplicaSet and CronJob. Missing
template labels make the comparison inconclusive because that workload may match.
Output is sorted by namespace, Service name and source document, capped at
10,000 input entries per collection, and contains only normalized identities,
source coordinates and `static_tool` evidence.

This is evidence about the supplied rendered inventories only. It does not
establish that a chart was deployed, that endpoints or pods exist at runtime, or
that traffic is unavailable. Services backed by externally managed endpoints
cannot be diagnosed from selector and pod-template metadata; selectorless
Services are therefore ignored. The caller owns normalization, effective
namespace attribution and render completeness. This comparison does not load
YAML, run Helm, query Kubernetes, validate Service ports, or make runtime outage
claims.
