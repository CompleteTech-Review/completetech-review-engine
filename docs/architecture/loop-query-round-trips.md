# Loop query round trips

`compareLoopQueryRoundTrips` compares caller-normalized observations of the
same data access site across two revisions. It uses the stable function and
site identities also used by `compareLoopDataAccess`; function names and source
locations are descriptive and do not bind the pair. Each observation supplies
the source file and line, whether the site is repeated, one maximum iteration
bound for each enclosing loop, and the maximum calls at the site per innermost
iteration. Loop bounds are ordered outermost to innermost.

For a matched repeated site in complete inventories, the comparator multiplies
all loop bounds by calls per iteration. It reports only a strict increase and
includes both source locations and both products. A larger outer bound can be
offset by a lower inner bound, so the total products determine whether there is
an increase. A known zero bound at any loop level, or zero calls per iteration,
makes the product zero, including when another factor is unknown or would
overflow.

Every product is a model-inferred upper bound from caller-supplied values. The
helper does not inspect control flow, execute a query, assume batching, measure
or claim latency, or establish that a supplied bound is accurate. Missing
bounds or call counts, incomplete inventories, and products outside JavaScript's
safe integer range make a comparison inconclusive. Inputs are limited to 10,000
sites per snapshot, 256 loop levels per site, 512 characters per identity or
function name, 1,024 characters per source path, and positive safe integer line
numbers. Bounds and call counts must be non-negative safe integers when known.
Identity stability, inventory completeness, and relevance of the supplied
bounds remain caller responsibilities.
