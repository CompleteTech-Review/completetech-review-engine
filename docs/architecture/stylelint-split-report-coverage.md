# Offline Stylelint split report coverage

`assembleStylelintSplitReport` is an internal adapter for already-decoded Stylelint
JSON results produced by partitions of one pinned execution. The caller provides a
non-empty expected partition roster with disjoint repository-relative file
assignments, one run ID, one 40 or 64 digit revision, a trusted checkout root, and
the executed Tier 0 Stylelint version. Every supplied part must match that run,
revision, root, and tool provenance. Each result source must belong to the files
assigned to its part. Duplicate partitions, duplicate file assignments, foreign
file reports, and mismatched provenance are rejected before admission.

Missing and failed partitions are retained as incomplete coverage. A decoded
result that omits an assigned file is also incomplete through
`admitStylelintJson`. Incomplete and parse-failure reports produce no diagnostics,
so partial output cannot appear clean. A complete set of clean per-file results
can produce complete empty evidence. The parts are assembled in roster order and
then passed once to `admitStylelintJson`, preserving its warning range mapping,
metadata filtering, and static evidence ceiling.

The helper bounds the roster, parts, and total assigned files to 1,000; each
partition is bounded to 1,000 decoded file results. The downstream admission
limits warnings to 20,000. Paths and coordinates are validated by the existing
admission and evidence mapper. Diagnostics remain Tier 0 `static_tool` evidence.

This adapter does not invoke Stylelint, verify that a run happened, authenticate
the supplied revision or tool pin, inspect the checkout, or prove that partition
assignments match a real invocation. The caller must bind those claims to the
reviewed execution. No local Stylelint run or live integration is implemented.
