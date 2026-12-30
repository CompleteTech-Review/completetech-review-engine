# Loop query serialization

`compareLoopQuerySerialization` compares caller-normalized observations for
repeated data access sites whose dispatch policy changes from bounded concurrent
dispatch to more serialized waiting (including serial waiting with
`concurrencyLimit: 1`). Each observation carries a stable function identity and
site identity, display name, source path and line, multiplicity, and an explicit
concurrency ceiling. The caller supplies one positive work item count that
applies to both revisions. Stable identities allow a moved line or file to
remain the same site; names and line numbers do not bind observations.

Concurrency ceiling is distinct from query batch size. A batch size bounds how
many items are combined into one request, whereas a concurrency limit bounds how
many independent dispatches may be in flight at the same time.

For complete inventories and a known positive safe integer work item count, the
comparator inspects identities present as `repeated` sites in both revisions. It
reports only when the explicit concurrency ceiling decreases and the minimum
number of dispatch waves increases. Dispatch waves use exact ceiling division,
computed as the integer quotient plus one when there is a remainder. A lower
concurrency limit that yields the same wave count (including limits larger than
the work set that remain one wave) produces no diagnostic. `single` and
`unknown` multiplicity sites are ignored.

A missing work item count, incomplete snapshot, or unresolved concurrency limit
for a matched repeated site makes the comparison inconclusive. Concurrency
limits, work item counts, and source lines must be positive safe integers when
resolved. Duplicate function/site identities and contradictory function names for
one function identity are rejected. Inventories are limited to 10,000 sites.

Every result is `model_inferred`. This offline comparison does not inspect or
execute code, connect to a database, run benchmarks, establish that an
observation is accurate, or claim elapsed time or actual runtime load. Wave
counts are arithmetic projections for the supplied work item count and
concurrency ceilings, not runtime measurements. Identity stability,
normalization, supplied workload relevance, and any decision to act on a result
remain caller responsibilities.
