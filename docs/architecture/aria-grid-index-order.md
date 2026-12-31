# ARIA grid explicit index ordering

`evaluateAriaGridIndexOrder` checks caller-normalized cells for backwards
explicit `aria-rowindex` and `aria-colindex` values in the caller's declared
source order. Each observation supplies grid ownership, row identity, source
order, positive resolved indices and optional positive spans. Grid ownership and
row identity are supplied by the caller; this helper does not discover nested
grids or rows.

Rows are compared by their earliest cell source order within one grid. Columns
are compared by source order within one row. Increasing gaps are allowed because
virtualized or omitted content may be absent from the observations. A later
range is reported only when it lies entirely before the preceding range;
overlapping ranges are not reported, and this helper does not check them. Row
ordering is independent of column ordering, and nested grids remain independent
when their caller supplied identities differ.

Dynamic indices, unresolved ownership, missing coordinates and inconsistent row
identity/index data are counted as uncertain and do not establish an ordering
failure. Only implicated observations on changed lines are passed to
`mapAriaRuleEvidence`; supplied rule identities without a mapping remain
explicitly unmapped. Inputs are bounded to 1,000 observations and diagnostics
are deterministic.

Evidence is capped at Tier 0 `static_tool`. This offline check does not inspect a
DOM, assert browser or screen reader behavior, or establish that a checker ran.
The caller must authenticate execution and bind the normalized observations,
rule mapping and changed lines to the reviewed snapshot.
