# StatefulSet rolling update partition coverage

`inspectHelmStatefulPartitionCoverage` reviews caller decoded Kubernetes documents
against a projected Helm render inventory. It accepts a current render and an
optional previous render. Only complete `apps/v1` StatefulSets whose raw document
identity agrees with the inventory path, document index, name, and namespace are
considered. Results carry `static_tool` evidence and do not represent a live rollout.

For a StatefulSet with explicit nonnegative safe integer `replicas`,
`spec.ordinals.start`, and `spec.updateStrategy.rollingUpdate.partition`, the desired
ordinal interval is `[start, start + replicas)`. `partition-coverage` reports the
number of desired ordinals below the partition and the number eligible for updates.
The calculation is constant space and does not enumerate individual replicas. An
unsafe interval end produces `unsafe-ordinal-arithmetic`; missing or malformed
required fields produce `incomplete-statefulset`.

For `OnDelete`, an explicitly supplied rolling update partition is preserved as an
`on-delete-partition-configured` observation. It is not used to claim update eligible
replicas because the controller does not automatically roll pods for this strategy.
The observation describes configuration only and does not claim an outage.

When both renders are complete, a current nonempty workload with no update eligible
replicas produces `no-update-eligible-transition` if the matching prior workload had
at least one eligible replica. Matching uses StatefulSet name and namespace, so
different namespaces are not paired. This indicates a change in declared partition
coverage; it does not establish pod health, rollout progress, or service impact.
Zero replica workloads do not produce coverage or transition findings.

Incomplete and failed inventories yield only a render diagnostic for that render.
Documents that disagree with their inventory identity are excluded with
`inventory-document-mismatch`. This check consumes normalized render data only. It
does not run Helm, parse YAML, inspect a cluster, change policy, or infer runtime
availability.
