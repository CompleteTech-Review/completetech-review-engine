# Helm pod affinity label keys

`inspectHelmPodAffinityLabelKeys` checks caller-decoded explicit
`matchLabelKeys` and `mismatchLabelKeys` in required and preferred pod affinity
and anti-affinity terms for rendered Deployments, DaemonSets, and StatefulSets.
For each exact term, it reports a key absent from that workload's complete pod
template label set and reports keys listed in both incompatible lists. Findings
retain the term relation, requirement, zero-based term index, resource identity,
and the `helm-render-inventory` template path and document index.

The caller must supply the workload's pod template labels and attest whether
that label set is complete. An empty string is a present label value. Labels on
workload metadata and labels on any other rendered document do not count. An
incomplete template label observation and a missing workload observation are
returned as unassessed. Incomplete or failed render inventories produce no
findings.

This is a static configuration observation: it does not predict scheduling,
evaluate selectors or topology, infer cluster version behavior, invoke Helm, or
contact a cluster. The helper trusts the caller's normalized observations and
their completeness flag; it does not parse raw rendered manifests or establish
that a render ran. Findings indicate explicit keys absent from the supplied
template label set, not a runtime scheduling outcome.
