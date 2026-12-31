# Loop query join expansion

`compareLoopQueryJoinExpansion` compares caller-normalized observations of
independent sibling collection joins at a stable function and query site. The
caller supplies the parent count, each join's identity and confirmed shape, and
an exact child cardinality for every parent in stable order. Only left joins
with caller-confirmed independent sibling correlations are estimated. A left
join contributes `max(1, child count)` rows for each parent, so the joined row
estimate is the sum, over parents, of the product of those contributions.
Individual collection row totals are also included in each increased-expansion
diagnostic to show which collection sizes changed alongside the product.

An empty child side therefore retains one joined row for that parent. Confirmed
one-to-one relationships are accepted only when every supplied cardinality is
zero or one. Incomplete inventories, unknown correlations, unsupported join
kinds, missing parent counts, or cardinality arrays that do not cover the stated
parent count make a matched site inconclusive. Changed join identity sets and
changed function/query site identities are not paired across snapshots.

Counts, intermediate products and totals must remain non-negative safe
integers. Duplicate site or join identities, invalid source coordinates,
contradictory function names, and invalid cardinalities are rejected. The
inventory is bounded to 10,000 sites and 100 joins per site.

Every result is `model_inferred`. This offline arithmetic does not parse SQL,
verify the caller's join or independence claims, inspect or execute queries,
measure performance, or predict latency. Identity stability, exactness and
relevance of supplied cardinalities remain caller responsibilities.
