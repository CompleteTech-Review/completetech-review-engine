# ARIA grid coordinate ranges

`evaluateAriaGridCoordinateRanges` checks caller-normalized cell coordinates and
spans against declared dimensions for explicitly identified grids. It accepts
positive row and column counts or `-1` for a total that is unknown or dynamic.
Cell coordinates and spans are positive one-based integers; omitted spans mean
one cell. The inclusive end is checked without adding the index and span, so
valid safe integer inputs cannot wrap during range evaluation.

An index greater than a known dimension, or a span whose inclusive end exceeds
it, is a confirmed range observation. A cell can produce one diagnostic even
when both axes exceed their dimensions. An unknown dimension or missing
coordinate cannot produce a claim on that axis. Missing grid ownership is
counted as inconclusive; an ownership ID that does not identify a supplied grid
is invalid input. Virtualized observations are evaluated only against the
declared total: callers must represent an unavailable total as `-1`, rather
than treating currently rendered rows as the grid's total.

The helper validates normalized rules and locations with
`mapAriaRuleEvidence`, then includes confirmed observations only when their
source line is changed according to `changed-lines`. A confirmed observation
on another line is counted as unchanged. Mapped diagnostics inherit only the
caller-supplied exact tool/version/rule mapping and Tier 0 static-tool
provenance. This module neither invents WCAG mappings nor runs a checker or
browser. It does not implement `aria-rowindex`/`aria-colindex` set-position
checks or discover grid ownership.

The caller must authenticate execution and bind observations, the declared
grid dimensions, mapping and changed-line index to the same reviewed snapshot.
The `executed` marker alone is not proof. No shared package export is added.
