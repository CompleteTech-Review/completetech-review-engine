# Offline queue consumer partition fit

`reviewQueueConsumerPartitionFit` compares an aggregate queue retention projection with a bounded inventory of independently serviced partitions. The caller supplies the aggregate snapshot and capacity plus zero to 128 partition records. Each partition has a stable identity, a normalized snapshot and its own capacity record. Each partition snapshot and capacity pair is evaluated by `reviewQueueRetentionDrainFit`; partition queue identity and revision must match the aggregate, and partition IDs must be unique.

The caller is responsible for normalizing units and ensuring that partition records describe mutually disjoint portions of the aggregate queue. The helper does not inspect a broker, establish that an inventory is actually complete, or prove that partitions are disjoint. `inventory` records the caller's `complete` or `partial` assertion. Empty inventories are valid; a partial inventory only supports conclusions about the partitions supplied.

The output retains the aggregate outcome and every partition outcome, including `empty-queue`, `age-unknown`, `capacity-missing`, `already-expired`, `within-retention` and `projected-shortfall`. It identifies all partition IDs with projected shortfalls. `concealedShortfall` is true when the aggregate fits and at least one supplied partition projects a shortfall. Results are sorted by partition ID, so reordering the caller's array does not change the result.

Each capacity bound must be explicitly supplied for that partition. The helper never splits or infers shared throughput across partitions. Duration calculations, exact lifetime boundary handling and unknown/expired distinctions are inherited from `reviewQueueRetentionDrainFit`. All results carry `model_inferred` evidence. A projected shortfall is a model budget comparison, not a prediction or observation of message loss; an expired age does not establish broker deletion.

Focused behavior is covered by `packages/evidence/test/queue-consumer-partition-fit.test.ts`.
