# Offline queue partition parallelism evidence

`compareQueuePartitionParallelism` compares caller-normalized before and after inventories for a consumer group identified by the exact `(environment, topic, group)` tuple. It reports a `partition-shortfall` when the after inventory configures more consumer slots than partitions. The result carries validator version `1.0.0` and `model_inferred` evidence.

## Input limits and rules

Each inventory accepts at most 500 records. Environment, topic, group and assignment strings must be trimmed, nonempty and no longer than 128 characters. Partition count, replica count and consumers per replica must be positive safe integers, and their product must remain a safe integer. Identical repeated records are coalesced; conflicting records for one environment, topic and group are rejected. Records are matched only within that exact tuple, so another environment or group reading the same topic is evaluated separately.

The comparison requires `assignment: "exclusive"` in both snapshots. Any other declared assignment mode produces an inconclusive observation because shared or unknown ownership semantics do not establish the one-partition-per-active-consumer cap. A valid exclusive inventory computes configured slots as `replicas × consumersPerReplica`, active consumers as the smaller of configured slots and partitions, and unavoidable idle slots as the positive difference between configured slots and partitions. Findings include those coordinates before and after. Exact fits do not produce a shortfall finding.

## Evidence boundary

This is deterministic offline arithmetic over supplied values. It does not connect to a broker, discover topics or consumer groups, validate deployed configuration, estimate throughput, or establish runtime load or lag. The `model_inferred` evidence level does not claim tests, drills, CI, broker access or live observations. Callers remain responsible for authorization and for binding inventories to the intended configuration revisions.
