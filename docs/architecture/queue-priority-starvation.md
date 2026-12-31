# Queue priority starvation comparison

`compareQueuePriorityStarvation` compares caller supplied normalized base and head
queue configurations. Each queue has an identity, an explicit service capacity and
unit, an explicit scheduling mode, and ordered classes. Each producer supplies a
sustained arrival bound in that same unit and a source location. The helper sums
multiple producers within a class, then allocates service in ascending numeric
priority order (lower numbers are served first).

A finding is emitted only when a class's unmet declared demand increases between
base and head. It includes the queue identity, class, demand, residual service
capacity, the higher priority classes consuming capacity, and the affected
producers' source locations. Exact capacity equality is served. Queues are
independent, so equal class names in different queues do not share demand or
capacity. Missing arrival bounds, mixed units, and scheduling modes other than
strict priority make that queue inconclusive.

Inputs are bounded to 100 queues, 100 classes per queue, 100 producers per queue,
and bounded names and paths. Ordering of queues, findings, contributors, and source
locations is deterministic. Evidence is capped at `model_inferred`. This private
offline comparison consumes synthetic or caller supplied normalized data only; it
does not select a broker, infer defaults or real workloads, inspect a live queue,
or establish runtime processing guarantees. Tool execution, package exports, and
runtime wiring are unchanged.
