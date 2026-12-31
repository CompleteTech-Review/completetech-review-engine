# Helm HPA render bounds evaluation corpus

`hpa-render-bounds-corpus-v1` replays fictional, caller-normalized Helm document
records against their matching render inventories through
`inspectHelmHpaScaleBounds`. Seeded observations include replicas below and above
explicit `autoscaling/v2` bounds, exact minimum and maximum controls, and a
corrected in-range render. Same-named workloads in separate namespaces must bind
to their corresponding HPA. The multi-document template verifies that both the
HPA and workload source locations retain their exact document indexes.

The fixture also includes an absent target and an omitted explicit replicas value.
Those cases remain unresolved and are reported separately from scoring. Finding
labels are matched one to one over the complete helper output, including target
identity, replica and bound values, evidence level, and both source locations.
The seeded corpus yields 5 true positives, 0 false positives and 0 misses, for
local precision 5/5 = 1.00 and recall 5/5 = 1.00. The below and above cases
preserve their replica counts; direction is derived from the count's relation to
the explicit minimum and maximum because the helper emits no separate direction
field.

This score describes only these synthetic local examples. Inputs are normalized
records rather than parsed Helm output, and the corpus does not use a cluster or
rendered customer data. It does not establish external evaluation performance,
set a release threshold, or change production behavior.
