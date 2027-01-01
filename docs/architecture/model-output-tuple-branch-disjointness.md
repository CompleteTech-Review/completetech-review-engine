# ModelGuard tuple branch disjointness

`compareModelOutputTupleBranchDisjointness` is a bounded, offline comparison
for `oneOf` output schemas. It reports a pair of alternatives when those same
zero based branch indices were disjoint before and have a complete common
tuple after. Diagnostics include the branch indices and every tuple position
participating in that common tuple. They contain no generated values.

The input contract is a root object containing only `oneOf` with at least two
branches. Each branch must be a fixed length tuple expressed with `type:
"array"`, a nonempty `prefixItems`, and `items: false`. Every position must
contain exactly one of `const` or a nonempty finite `enum` of primitive JSON
values. An optional primitive `type` (or distinct list of primitive types) is
checked against each value. Duplicate values and unsupported schema keywords
make the comparison inconclusive. Tuple lengths are limited to 64 and each
enum to 64 values.

For a pair of same indexed branches, the comparison checks each position
independently. A position intersects when the two finite domains share a JSON
value; the pair overlaps only when lengths match and every position
intersects. Different tuple lengths or one disjoint position prevent a
finding. Branches absent at either old index are not treated as previously
distinguishable pairs. Existing overlaps are not reported as newly
introduced.

Inputs are also bounded to 20,000 visited values, depth 12, width 1,000, and
512 UTF-16 units per string or key. Malformed, cyclic, variadic, unbounded, or
out of scope schemas return one `inconclusive` diagnostic with no partial
findings. Evidence is capped at `model_inferred`; this is finite-domain
comparison, not a general schema solver, model invocation, or runtime output
validation.

Focused offline verification uses
`packages/evidence/test/model-output-tuple-branch-disjointness.test.ts`.
