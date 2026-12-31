# Loop query pool waves

`assessLoopQueryPoolWaves` compares caller-normalized query call counts and
caller-confirmed simultaneous dispatch groups across two revisions. For each
group it computes a lower bound on execution waves per bounded connection pool.
Sites in separate pools can proceed in parallel, so the group's minimum is the
largest pool wave count. Sites within one pool share its capacity. The result
also reports the largest per-site wave count and the additional waves visible
only when those sites are considered together.

Pool capacities must agree for all sites assigned to the same pool in a
snapshot. Group identities and members must match across snapshots; groups are
evaluated independently, so one group does not overlap a later group. Counts
are nonnegative safe integers. Unknown call counts or pool membership, or a
sum that exceeds the safe integer range, make the result inconclusive. Inputs
and outputs are bounded to 10,000 sites and groups, and output ordering is
deterministic.

The result is an analytical lower bound based only on supplied counts,
capacities, and simultaneous groups. It does not predict measured latency or
throughput, establish that a pool is configured as stated, inspect or execute
queries, or make runtime decisions. Evidence remains `model_inferred`; this
private module adds no tool execution, package export, or runtime wiring.
