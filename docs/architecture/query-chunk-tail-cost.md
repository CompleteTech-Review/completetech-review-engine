# Query partition batch call comparison

`compareLoopQueryPartitionBatches` compares caller-normalized observations at
matched function and access site identities. Each revision supplies the item
counts for independent groups and the explicit maximum items per request. Each
group requires its own request sequence, so calculated calls are the sum of
`ceil(group item count / batch size)` for every group. Empty groups add zero.
Group order does not affect the result.

The comparison requires complete inventories, resolved non-negative safe integer
group counts, positive safe integer batch sizes, and equal total item counts at
each matched site. Mismatched totals, unresolved values, or incomplete inventories
produce an inconclusive result. Inputs are bounded to 10,000 sites and 10,000
group entries per snapshot. Totals and call sums must remain safe integers.
Increases include the before and after source locations and exact total item and
call counts. A distribution change with an unchanged total can therefore expose
extra calls caused by rounding each independent group separately.

The evidence ceiling is `model_inferred` for every result. This offline arithmetic
comparison does not inspect or execute code, verify the supplied inventory or workload, estimate
wall-clock time, apply payload limits, or model database execution. The caller
owns identity stability, group boundaries, completeness, and workload relevance.
No tests, drills, or load tests are implied by this evidence.
