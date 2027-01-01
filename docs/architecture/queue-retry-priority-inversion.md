# Queue retry priority inversion comparison

`compareQueueRetryPriorityInversion` compares caller-supplied normalized `base`
and `head` snapshots containing queue configurations and explicit retry routes.
Each queue declares an identity, a scheduling discipline, a numeric priority
direction (`lower-is-higher`, `higher-is-higher`, or `unknown`), and an optional
map of class names to finite safe-integer priorities. Each retry route declares
an identity, `sourceQueueId`, `sourceClass`, `targetQueueId`, and `targetClass`.

A finding is emitted only when a retry route exists in both snapshots with the
same target queue identity, both target queues declare `strict-priority`
scheduling and a known priority order, both target queues supply priority maps
containing the route's target classes, and at least one fresh class satisfies:

1. In `base`, the fresh class is strictly ahead of the route's `base` target
   class under `base`'s declared priority order.
2. In `head`, the route's `head` target class is strictly ahead of that fresh
   class under `head`'s declared priority order.

Each finding preserves both queue identities (`sourceQueueId` and
`targetQueueId`), the route identity, `baseTargetClass`, `headTargetClass`,
`crossedClasses`, `equalPriorityClasses`, and sorted `sourceLocations`.

## Distinguishing ties and inconclusive cases

- **Equal priorities:** When a previously higher-priority fresh class ties with
  the route's `head` target class, it is recorded in `equalPriorityClasses` (if
  another class was strictly crossed) or `equalPriorityRouteIds` (if no strict
  crossing occurred). Equal priorities are never reported as proven strict
  inversions.
- **Same-class retry routes:** A route returning to the same class with
  unchanged priority ordering produces no finding, tie, or inconclusive entry.
- **Queue isolation:** Class priority lookups are scoped strictly to the target
  queue identity using own-property checks (`Object.hasOwn`). Unrelated queues
  that share class names never affect each other, and prototype property names
  are treated as missing classes.
- **Inconclusive routes:** Routes are reported in `inconclusiveRoutes` with an
  explicit reason when the base route is missing (`missing-base-route`), the
  target queue is missing (`missing-target-queue`), the route changed target
  queues (`target-queue-changed`), scheduling is `unknown`
  (`unknown-scheduling`) or not `strict-priority` (`non-strict-scheduling`),
  `priorityOrder` is `unknown` (`unknown-priority-order`), the priority map is
  omitted (`missing-priority-map`), or a target class is absent from the
  priority map (`missing-class-priority`).

## Bounds and evidence limits

Inputs are bounded to 100 queues per snapshot, 200 retry routes per snapshot,
100 classes per queue priority map, and 1,024-character identifiers/paths.
Priorities must be finite safe integers. Output ordering is deterministic across
findings, tie IDs, inconclusive routes, crossed classes, and source locations.

Evidence is capped at `model_inferred`. This internal offline helper consumes
caller-supplied normalized configurations only; it does not predict starvation,
runtime delay, throughput, or queue depth, does not infer broker defaults, and
does not inspect live queues or run load tests. Package exports, tool execution,
and runtime wiring are unchanged.
