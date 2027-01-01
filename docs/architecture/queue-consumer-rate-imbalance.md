# Queue consumer rate imbalance

A queue can have spare capacity while one partition receives more work than its
assigned consumers can process. Suppose two partitions can each process five
messages per second. Arrivals shift from four and four to seven and one. The
queue still has two messages per second of spare capacity, yet the first
partition now has a deficit of two messages per second.

## Snapshot contract

`compareQueueConsumerRateImbalance({ base, head })` is an internal offline helper
in `@ctr/evidence`. Each side contains up to 100 queues. Each queue has a stable
`id` that includes any distinguishing scope, an `inventory` assertion of
`complete` or `partial`, and up to 128 `partitions`. Each partition supplies an
`id` unique within that queue, a source `location` with a `file` and optional
positive safe integer `line`, and two rates.

- `arrivalRate` describes traffic assigned to the partition.
- `processingRate` describes service assigned exclusively to that partition.

Each known rate has a nonnegative safe integer `value` and a `unit` such as
`messages/s`. Use `'unknown'` or omit a rate when the assignment is unknown.
Zero explicitly declares no arrivals or no service. All rates for one queue
must use the same unit within and across snapshots. The helper performs no
unit conversion.

IDs, units and file paths are trimmed, case-sensitive and nonblank. Their input
limits are 256, 64 and 1,024 characters respectively. Malformed records, extra
fields, duplicate queue or partition identities and oversized inputs throw,
including in unmatched or partial queues.

## Outcomes

Only queues present on both sides are compared. Within each queue, every
partition contributes to its snapshot totals, including added or removed
partitions. Only retained partitions can establish a new excess.

- `inconclusiveQueues` records a partial or empty inventory, unknown assignment,
  unit mismatch or unsafe total on either side. Even an idle partition needs
  explicit service. The helper sums with `BigInt` and requires both totals to fit
  in safe integers before subtracting. It reports the first applicable reason
  in the base, then the head, then checks units across snapshots.
- `aggregateOverloads` records a head queue whose total arrival rate exceeds its
  total processing rate. It includes the totals, aggregate deficit and head
  sources. The queue produces no partition findings.
- `findings` records a transition from arrivals at or below assigned processing
  to arrivals strictly above it while head processing covers total arrivals.
  Each finding includes both local rate pairs and locations, the common unit,
  head totals, `localDeficit` (local arrivals minus processing) and
  `aggregateSpareCapacity` (total processing minus arrivals). Zero aggregate
  spare capacity qualifies. An existing excess produces no finding even if it
  grows.

Results are ordered by queue ID and then partition ID. Source lists are ordered
by file and line. All evidence is `model_inferred`.

## Evidence limits

The caller must authorize the data, bind each snapshot and location to the
correct revision, and establish complete, disjoint assignments. The comparison
does not inspect a broker, move spare consumers between partitions, estimate
drain time, run load tests or establish observed throughput. An empty result
cannot establish runtime capacity. Public exports, tool execution and blocking
policy are unchanged.
