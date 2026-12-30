# Loop query result growth

`compareLoopQueryResultGrowth` compares caller-normalized observations for the
same read site across two revisions. A site carries the stable function and
site identities, source location, multiplicity, product of its enclosing loop
iteration bounds, and normalized effective per-read row limit. Callers should
include nesting context in `siteIdentity` when nested reads need distinct
identities. Stable identities bind sites across changed names, files, and lines.

For matched sites repeated in both complete inventories, the comparator
calculates the row budget upper bound as `iterations × maxRows`. It reports
`row-budget-increased` only when the after product is larger, and includes both
factors, products, and source locations. Therefore an iteration increase can
outweigh a smaller cap; equal products and reduced products produce no growth
diagnostic. Zero iterations produce a zero bound. A larger cap can still yield
no diagnostic when the total product falls.

The comparison requires known multiplicity, a non-negative safe integer
iteration product, and an explicit finite positive safe integer row cap on both
sides. Unknown multiplicity, missing iteration bounds, unbounded or unknown row
limits, incomplete inventories, and products beyond the safe integer range are
reported as inconclusive with separate reasons. Malformed sites, duplicate
identities, contradictory names for one function identity, unsafe locations,
and inventories above 10,000 sites are rejected.

Every result is `model_inferred`. Products are arithmetic upper bounds for the
caller-supplied factors; they are not estimates of actual rows, query
execution, latency, cache behavior, or database behavior. The comparator does
not inspect code or SQL and relies on callers for identity stability, normalized
limits, valid iteration bounds, and inventory completeness. It remains an
internal `@ctr/evidence` helper.
