# Queue partition drain skew

`compareQueuePartitionDrainSkew` compares two complete assignments for one queue
offline. For example, two consumers can process four and two messages per second.
With four messages on one partition and two on another, matching each consumer to
its share drains the queue in exactly one second. Assign both partitions to the
slower consumer and it needs three seconds. The pooled estimate still says one
second because it counts the idle consumer's rate.

## Input contract

Supply one `queueId`, a nonnegative `deadlineMilliseconds` shared across snapshots,
and `before` and `after` objects. Each snapshot has two arrays of 1 to 128 records.

- Each partition in `partitions` has an `id` and a nonnegative `backlogMessages`.
  Both snapshots must declare the same partition IDs, including empty partitions.
- Each consumer in `consumers` has an `id`, a positive `messagesPerSecond` and a
  `partitionIds` array of 0 to 128 entries. An empty list means idle. Each
  partition must appear exactly once across these lists.

All numbers must be safe integers. IDs are case-sensitive, nonblank strings of at
most 256 characters, trimmed before comparison. Duplicate IDs within an inventory,
unknown partitions, incomplete or repeated assignments, and unexpected fields
raise an error. The caller must authorize the data, bind it to the reviewed
revisions and establish that the inventories are complete. The helper cannot
detect an omission shared by both snapshots.

## Comparison and limits

Consumers run concurrently. Each consumer shares its fixed rate across all its
partitions. The helper sums their messages before computing
`ceil(messages * 1000 / messagesPerSecond)`. The longest drain determines
whether the snapshot fits. Equality meets the deadline. The aggregate projection
pools all work and rates for comparison only. Sums, products and division use
`bigint`, and derived counts, rates and milliseconds are decimal strings.

Only a change from feasible to late produces `new-drain-deadline-miss` findings.
Each identifies a limiting consumer, its positive-backlog partitions, the required
time, the shortfall and whether aggregate capacity still fits. Exact ties produce
one finding per tied consumer. Durations are compared before rounding for this
purpose. Consumers, findings and partitions are ordered by ID. If work, rates or
consumer membership also change between snapshots, the comparison alone cannot
attribute the miss to reassignment.

This internal `@ctr/evidence` helper models existing work only. It excludes
rebalancing, retries and future arrivals. It makes no broker calls, runs no load
tests and provides no guarantee of observed throughput. Evidence is capped at
`model_inferred`. Package exports, sandbox integration and UI remain unchanged.
