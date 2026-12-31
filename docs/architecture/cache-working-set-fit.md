# Cache working set fit

`compareCacheWorkingSetFit` compares caller normalized base and head inventories of
minimum simultaneously resident cache entries with explicit usable byte capacities.
Each family names one disjoint population of keys and supplies its minimum resident
count and minimum entry size. Records are grouped by deployment scope and cache
identity; cache names alone never combine separate deployments. A known family
contributes `minimumResidentCount × minimumEntryBytes` to the cache total.

Both snapshots must be declared complete and disjoint. The same family identities
must appear in each snapshot, and each cache needs a known usable capacity in both
budget inventories. Unknown or unset sizes and capacities, missing families,
incomplete inventories and populations not established as disjoint make that cache
inconclusive. Inputs are caller normalized; this helper does not infer population
overlap, entry sizes, compression, or usable capacity.

The comparator reports a `new-deficit` only when the base total fits its capacity
and the head total exceeds its capacity. Totals and per-family products use exact
integer arithmetic; aggregate byte values are decimal strings so large products
remain exact in the output. Contributions are sorted by family identity. All results
carry `model_inferred` evidence because the inventories and budgets are supplied by
the caller.

This is a configuration model, not runtime sampling. It does not estimate cache
hit rates, observe resident entries, or change eviction policy. The caller remains
responsible for binding complete normalized inventories, disjoint family definitions,
minimum counts, entry sizes, deployment identities and capacities to the reviewed
change.
