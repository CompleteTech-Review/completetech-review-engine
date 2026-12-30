# Loop query fanout

`compareLoopQueryFanout` compares caller-normalized observations for the same
data access site across two revisions. The caller supplies stable function and
site identities, source locations, whether each site is repeated, and one
explicit maximum iteration count for every enclosing loop. Bounds are listed
from the outermost loop to the innermost loop.

The comparator reports an increased upper bound only when both complete
snapshots contain the same site, both mark it repeated, and both establish one
call per iteration. It multiplies the enclosing loop bounds and includes the
old and new products with their locations. A zero iteration bound gives a zero
product. Loop nesting order does not affect the product, and unchanged or
smaller products do not produce a diagnostic.

These products are model-inferred upper bounds, not measured query counts or
predictions of actual execution. They assume each supplied loop bound is valid
and that the call occurs exactly once in each represented iteration. The
comparator does not inspect control flow or execute application code; callers
must mark snapshots incomplete when control flow or the site inventory is
incomplete. Missing bounds, unknown calls per iteration, and products beyond
JavaScript's safe integer range make the comparison inconclusive. A complete
result therefore says only that the supplied observations were comparable; it
does not establish runtime behavior. Batch-size analysis, timing estimates,
query execution, and automatic blocking decisions are outside this helper.
