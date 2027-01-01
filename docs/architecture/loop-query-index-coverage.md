# Loop query index coverage

`compareLoopQueryIndexCoverage` compares caller-resolved equality predicates at
retained read sites against declared ordinary index key columns. Read sites are
matched across revisions by stable `functionIdentity` and `siteIdentity`, using
the same identity convention as `compareLoopQueryRowLimits`. Paths and lines
are display locations and do not participate in matching. Schema and relation
are both part of relation matching, so same-named relations in different
schemas cannot share index coverage.

For a repeated read present in both complete snapshots, the comparator measures
the longest leading index prefix whose columns all occur in the site's resolved
equality-column set. It reports `index-prefix-coverage-lost` only when the best
supported prefix gets shorter. A surviving ordinary index with an equal or
longer covered prefix prevents a finding. Single and unknown multiplicity, a
site missing from either revision, or a changed relation are ignored.

The caller supplies ordered ordinary index key columns; included columns must
be omitted. Partial, expression, and unknown index records cannot establish a
prefix. If one of these records exists on a relation where a supported prefix
loss would otherwise be reported, the result is inconclusive because the
unsupported index could affect the comparison. Incomplete snapshots are also
inconclusive. Duplicate site or index identities, malformed names and columns,
and oversized inventories are rejected.

All observations are `model_inferred`. The helper does not parse SQL, prove
predicate semantics, inspect database catalogs, select a query plan, execute a
query, or measure latency. Callers are responsible for supplying complete
inventories, correct stable identities, resolved equality columns, and accurate
index definitions. This module remains internal to `@ctr/evidence`; package
exports are unchanged.
