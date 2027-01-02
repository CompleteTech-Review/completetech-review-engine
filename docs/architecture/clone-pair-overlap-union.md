# Unique duplicated lines per reviewed file pair

`compareClonePairOverlapUnion(base, head)` takes two results from the
[jscpd adapter](jscpd-report-pairs.md), each with a caller-supplied `complete`
flag. If either inventory is missing or lacks `complete: true`, the result is
`incomplete` with no observations or evidence level. Two complete inventories
with no common file pair produce a `complete` result with empty lists.

## Reading the comparison

Only unordered pairs of normalized paths present in both revisions appear in
`pairs`. Each side reports `baseLines`, `headLines` and signed `change` (head
minus base). For example, ranges 2–6 and 5–9 cover eight distinct lines.
Moving that coverage to 20–27 leaves the change at zero. The other file can
grow or shrink independently. Each revision's example is the first actual
pair in path and coordinate order. It illustrates the group without claiming
that the same block survived or identifying which lines caused the change.

Both endpoints contribute their full inclusive spans, even when only one
overlaps a changed line. A line shared with two partners counts once for
each partner. The separate `sameFile` list unions both endpoints together
per path. Adding these results across pairs can double-count lines. The
[changed-line metric](clone-changed-line-coverage.md) still counts only
intersections with changed lines once per file across all partners.

## Bounds and assumptions

Each inventory accepts up to 2,000 dense entries with repository-relative
paths and positive safe integer coordinates. Sorting by start and counting
only the uncovered suffix of each interval handles repeated, mirrored,
nested and adjacent reports in O(n log n) time and O(n) space, independent
of span length. Examples contain only paths and line coordinates.

The caller must bind comparable review scopes, detector settings, revisions,
completeness and provenance. The adapter filters by changed lines, so changes
in the review scope can affect totals. These results cannot establish scan
coverage, track renames or measure repository-wide duplication. The helper
requires matching Tier 0 jscpd versions. Evidence reaches `static_tool` only
when both projections carry that level, otherwise it remains `model_inferred`.
This internal comparison runs no tools, tests or drills and has no sandbox,
publication or UI integration.
