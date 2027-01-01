# Loop query batch result fit

`compareLoopQueryBatchResultFit` compares caller-normalized lookup sites across
two revisions. A site has stable function and site identities, source location,
multiplicity, requested-key count, maximum batch size, and per-query row limit.
The caller also states whether each requested key returns one row, whether keys
are deduplicated, and whether continuation handling retrieves rows beyond the
limit. Unresolved counts or handling stay unknown.

For complete inventories, the comparator reports a newly introduced mismatch
only when the site is repeated in the new revision, a full batch is feasible,
the caller-established one-row-per-key contract applies, keys are not
deduplicated, continuation is not handled, and the feasible batch size exceeds
the known row limit. The feasible batch size is the lesser of requested-key
count and maximum batch size. Equality is safe under this model. A short final
batch does not make an oversized full batch safe when enough keys exist to form
one; a request smaller than the maximum batch is evaluated at its actual size.
Reducing the maximum batch size can compensate for a reduced row limit.

Unknown cardinality, one-row contract, deduplication, or continuation behavior
makes a matched repeated-site comparison inconclusive. Incomplete inventories
are also inconclusive. Malformed or unsafe counts, invalid identities and
locations, duplicate sites, contradictory names, and inventories above 10,000
sites are rejected.

Every result is `model_inferred`. The comparator does not inspect or execute
queries, prove the caller's row-cardinality contract, measure performance, or
establish that a runtime truncates results. It identifies a conditional risk
from supplied bounds; query semantics, deduplication, continuation behavior,
and identity stability remain caller responsibilities.
