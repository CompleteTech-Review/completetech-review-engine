# Cache tier capacity amplification

`reviewCacheTierCapacityAmplification` is an internal, offline evidence model. It
takes explicit node byte budgets and named entry groups. Each group supplies an
entry size, entry count, and copy count for each node. Its projected bytes on a
node are `entrySizeBytes × entryCount × copies`; each product and sum is exact.
Numbers must be nonnegative safe integers, or canonical decimal strings up to
100 digits. Results express byte values as decimal strings so large products
are not rounded.

Node and group identities must be unique; group identity is the pair of scope
and name. Repeated placements of one group on the same node are rejected. Every
group must specify a placement for a node before that node's total is conclusive.
An explicit zero copy count means no copies there. Assignments to nodes absent
from the supplied node list are returned as removed-node assignments and do not
count against current node budgets.

For a fully specified node, the result reports an exact total, whether it fits,
and the positive-byte groups contributing to an overcommitted node. Fleet-wide
capacity is not used to mask a per-node overcommit. Missing assignments leave
the node total and status inconclusive. Inputs are bounded to 1,000 nodes,
groups, and placements per group. Evidence is capped at `model_inferred`: this
model does not infer placement, inspect a live cache, measure metadata or
runtime overhead, or establish production capacity.
