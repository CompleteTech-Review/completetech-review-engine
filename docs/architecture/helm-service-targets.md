# Offline Helm Service target comparison

`compareHelmServiceTargets` compares caller-normalized Service equality selectors
and workload pod-template labels against two `projectHelmRenderInventory`
results. Each normalized Service and template carries the chart identity, render
revision, namespace, template path, and document index. Those coordinates and
resource identities must resolve to the supplied inventory, and the separately
declared completeness value must agree with that inventory.

Only retained Services with a nonempty equality selector are considered. A
candidate loss is reported when the prior selector matched at least one supported
workload template in the same namespace and no template in the later complete
render matches the later selector. Multiple matching templates are handled as a
set, so one surviving match prevents a loss. Selectorless Services are ignored.

Incomplete or failed renders produce `render-unavailable` and no losses.
Unsupported or unresolved workload templates produce
`unresolved-or-unsupported-template` and suppress conclusions for the comparison.
Every result is capped at `static_tool` and describes only supplied normalized
configuration evidence. This helper does not run Helm, query a cluster, or
establish deployed state or an actual outage.
