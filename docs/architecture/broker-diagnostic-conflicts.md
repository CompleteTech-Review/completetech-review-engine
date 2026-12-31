# ScaleArchitect broker diagnostic conflicts

`assessScaleArchitectBrokerObservations` validates the request, finding, existing evidence, and every broker observation before
resolving repeated observations. Each observation scope must match the authorized
request. Stale observations and existing evidence are rejected. Finding links are
used only when their full scope matches the current observation; stale links do
not join.

Within that scope, an observation identity includes broker, queue namespace and
name, diagnostic ID, and evidence reference. Identical replays for one identity
collapse to one observation. If the same identity has incompatible outcome,
source, or tier claims, it contributes an inconclusive observation and cannot
raise the finding. Different evidence references remain independent; a separate
valid reproduction and unrelated valid evidence remain available to the existing
ScaleArchitect evidence assessment. Diagnostic IDs in different queue
namespaces do not collide.

Finding links remain independently supplied and are matched on the exact scoped
broker, queue, and diagnostic identity. The existing assessor still controls
finding levels, references, and matching card and summary text. An incomplete
inventory retains its incomplete wording and does not change the broker
threshold evaluation.

This is an offline adapter. It does not contact a broker, interpret diagnostic
thresholds, authenticate reports or associations, or prove execution. The caller
must authorize the scope and verify report origin, execution, completeness, and
finding links.
