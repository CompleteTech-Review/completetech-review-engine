# ARIA table span header coverage

`compareAriaTableSpanHeaderCoverage` compares caller-normalized snapshots using
explicit table and cell identities, one-based coordinates, spans, and header
associations. It only evaluates retained data cells present in both snapshots
under the same table ID. For each such cell, it unions the intervals of the
associated `column_header` cells and returns the portions covered before but no
longer covered after. Adjacent and overlapping intervals are merged. A
replacement header that retains the same coverage creates no loss. Associated
`row_header` cells do not contribute column coverage.

Table row and column totals are positive integers or `-1` for unknown or
dynamic totals. Cell coordinates and optional spans are positive safe integers;
an omitted span means one. With known totals, the complete inclusive span must
fit within both axes, following `aria-grid-coordinate-ranges`. Header IDs are
scoped to their table. Table IDs and cell IDs within a table must be unique,
and every available association must identify a supplied header cell. The
helper rejects malformed or ambiguous identities and inputs over 1,000 tables, cells, or associations in each snapshot. Arithmetic is checked before
intervals are formed.

Associations have an explicit `available` or `unavailable` status. Unavailable
associations and retained cells in tables with an unknown row or column total
increment `inconclusive`; they are never treated as an empty association set.
New or removed cells and tables are outside this retained-cell comparison.
Losses are sorted by table ID and cell ID, with intervals in ascending column
order. Evidence is capped at Tier 0 `static_tool`.

This internal helper consumes normalized data only. It does not traverse a DOM,
run a checker, infer browser header association algorithms, or make runtime or
conformance claims. The caller supplies and authenticates both snapshots and
their associations. No shared package export is added.
