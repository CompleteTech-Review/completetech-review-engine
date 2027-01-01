# ARIA grid overlaps

`evaluateAriaGridOverlaps` compares caller-normalized cells belonging to explicitly
identified grids. Coordinates and spans follow the conventions of
[ARIA grid coordinate ranges](aria-grid-coordinate-ranges.md): positive one-based
integers, omitted spans mean one cell, and `-1` grid totals represent unknown or
dynamic totals. A null grid ID or missing coordinate is unresolved placement and
is counted separately; it cannot produce an overlap witness. An ID absent from
the supplied grid list is invalid input.

Each diagnostic names two source locations and the first shared coordinate: the
maximum of their starting row indices and column indices, provided that point is
inside both inclusive rectangles. Rectangles are intersected directly, so large
spans do not expand into lists of covered cells. Input cells are put in stable
identity order before pairs are evaluated. The default diagnostic limit is 100;
callers may supply a limit from zero through 1,000. If another witness exists
past the limit, `incomplete` is true. A complete empty diagnostic list only means
that the supplied resolved observations have no pairwise overlap.

The input and work are bounded to 1,000 grids and 1,000 observations. The helper
returns Tier 0 `static_tool` evidence for each witness, conditional on the caller
having authenticated the normalized observations. It does not execute a tool,
inspect a DOM, infer placement, validate grid bounds, or map a finding to WCAG.
The caller must establish that the observed coordinates and ownership refer to
the same reviewed snapshot. Unresolved placement remains distinct from a proven
overlap.
