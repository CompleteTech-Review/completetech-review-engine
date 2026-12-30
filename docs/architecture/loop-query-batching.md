# Loop query batching

`compareLoopQueryBatching` compares caller-normalized observations for repeated
query or data access sites. Each observation has a stable function identity and
site identity, display name, source path and line, multiplicity, and an explicit
fixed batch size. The caller supplies one item count that applies to both
revisions. Stable identities allow a moved line to remain the same site; names
and line numbers do not bind observations.

For complete inventories and a known non-negative safe integer item count, the
comparator considers identities present as repeated sites in both revisions. It
reports only when the explicit batch size decreases and the calculated number
of calls increases. Calls use exact ceiling division, computed as the integer
quotient plus one when there is a remainder. A lower batch size that rounds to
the same number of calls produces no diagnostic. An empty workload has zero
calculated calls.

A missing item count, incomplete inventory, or unresolved batch size for a
matched repeated site makes the comparison inconclusive. Batch sizes must be
positive safe integers when resolved; item counts and source lines must also be
safe integers. Duplicate function/site identities and inconsistent names for
one function identity are rejected. Inventories are limited to 10,000 sites.

Every result is `model_inferred`. This offline comparison does not inspect or
execute code, establish that an observation is accurate, measure latency, or
estimate latency. Its call counts are arithmetic projections for the supplied
item count and batch sizes, not runtime measurements. Identity stability,
normalization, supplied workload relevance, and any decision to act on a result
remain caller responsibilities.
