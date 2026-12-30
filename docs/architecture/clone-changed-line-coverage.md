# Offline clone changed-line coverage

`summarizeCloneChangedLineCoverage` consumes the retained result from
`correlateCloneBlocks` and the same caller-normalized changed head lines. For each
retained duplicate diagnostic, it considers only pair sides marked as overlapping
changed lines. It intersects those inclusive block ranges with changed-line ranges,
then unions the intersections by repository-relative path across all pair sides.
Nested, overlapping, reversed, repeated and same-file pairs therefore count each
changed line once. It counts intervals arithmetically and does not expand them into
individual line numbers.

The result lists every supplied changed file in sorted path order, including files
with zero covered lines, and reports the sum as `totalChangedLines`. Provenance and
evidence level are carried from the pair projection. When either the projection or
the changed-file input is unavailable, the result is `incomplete` and its file and
total values are `null`; a complete input with no covered lines is `complete` with a
zero total.

This measures only changed lines intersecting pairs retained by the existing
jscpd projection. It does not establish report completeness, scan completeness,
repository-wide duplication, clone thresholds, or that all duplicate blocks were
reported. The caller must bind the changed lines, pair projection, provenance and
origin to the same reviewed head. This helper remains internal to the evidence
module and does not alter package exports, sandbox execution or publication.
