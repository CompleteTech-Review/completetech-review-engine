# Loop query empty-batch work

`compareLoopQueryEmptyBatchWork` compares caller-normalized observations for
repeated query or data-access sites across two revisions. Function and site
identities bind a retained access site; display names and source locations do
not. Each site supplies the number of empty batches in the workload, the total
calls made for those batches, and the caller's empty-input behavior contract.

The comparator reports an increase only when both complete inventories contain
the same repeated site, the caller marks empty input as requiring no work in
both revisions, both workloads contain the same nonzero number of proven empty
batches, and calls for those batches increased. The caller must identify the
same comparable inputs on each side. If upstream filtering prevents calls for
empty batches, the supplied call count remains zero and no finding is emitted.
All-populated workloads also produce no finding. Unmatched or unrelated sites
are ignored; unknown behavior, incomplete inventories, or different empty-batch
counts make a matched comparison inconclusive.

Results are capped at `model_inferred`. This offline arithmetic comparison does
not inspect or execute code, establish that caller observations or contracts are
correct, measure database latency, or infer that every empty input is redundant.
Identity stability, workload comparability, and the no-work contract remain the
caller's responsibility.
