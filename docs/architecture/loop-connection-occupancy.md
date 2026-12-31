# Loop connection occupancy

`compareLoopConnectionOccupancy` compares two caller-normalized snapshots for
one identified pool. It reuses the `functionIdentity` and `siteIdentity`
convention used by loop query fanout, so a moved access can be matched across
revisions without combining unrelated functions or sites.

For each stable repeated site, the estimator computes the product of enclosing
loop bounds, then caps active iterations at the supplied trusted parallelism.
It multiplies that count by the supplied number of connections held per active
iteration. The resulting per-site demand is compared with the explicit pool
limit in each snapshot. A `pool-budget-crossing` means the before demand was at
or below its pool limit and the after demand is above its pool limit.
`above-budget-increase` means both demands were already above their respective
limits and the after demand increased. Demand from distinct sites is never
summed.

Sequential execution is represented by parallelism `1`; a zero loop bound
produces zero demand. Missing parallelism, connection counts, loop bounds, pool
limits, incomplete snapshots, or different pool identities yield an
`inconclusive` result. Unsafe loop or demand multiplication also yields
`inconclusive`. Malformed values, duplicate identities, invalid paths, and
inventories over 10,000 sites are rejected. Loop nesting is limited to 256.

Every result is versioned and capped at `model_inferred`. The caller must
establish stable identities, complete inventories, trusted per-site
parallelism, connections per active iteration, and correct pool attribution.
This bounded offline estimate does not inspect or execute code, observe
connections, establish latency, predict exhaustion, or report load-test
results. It stays internal to `@ctr/evidence` and does not change the broader
PerfLens integration status.
