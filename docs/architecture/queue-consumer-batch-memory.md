# Offline queue consumer batch memory fit

`reviewQueueConsumerBatchMemory` estimates the decoded memory upper bound for active queue batches grouped by an explicit consumer process. For each batch, the caller supplies its maximum concurrent message count and either a known decoded bytes per message bound or an explicit missing state. The helper multiplies those bounds and sums only batches listed in the same process snapshot. It compares before and after snapshots with the caller supplied process budget and reports when the after upper bound newly crosses that budget or was already over it.

Equality with the process budget fits. A missing decoded size makes the process total unknown; it is never treated as zero. Arithmetic is exact even when products exceed JavaScript's safe integer range. Optional retained encoded buffer sizes are summed and reported separately; they are not added to the decoded memory comparison.

The caller must establish which batches are simultaneously active in each process, the message count bound, decoded size bound, budget, revision and source location. The helper does not discover process topology, account for allocator overhead or other memory, measure runtime load, inspect a broker, or claim that the process will exhaust memory. A budget crossing means only that the caller supplied upper bound exceeds its supplied budget. `model_inferred` evidence does not establish an observed runtime condition.

This analysis is separate from broker prefetch counts: prefetch is not used to infer simultaneous batches or message counts. Unrelated process entries are evaluated independently. Results are sorted by process ID and batch ID for deterministic output.

Focused behavior is covered by `packages/evidence/test/queue-consumer-batch-memory.test.ts`.
