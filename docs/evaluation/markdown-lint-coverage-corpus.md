# DocSmith markdownlint coverage corpus v1

`markdown-lint-coverage-corpus-v1` is a fictional offline replay corpus for
`normalizeMarkdownLintEvidence`. It supplies trusted synthetic markdownlint
provenance and explicit reviewed file sets where coverage is complete. Cases
cover a multi-line warning intersecting the second of two disjoint changed
ranges, a diagnostic in a reviewed unchanged file, a complete empty review,
missing reviewed-file inventory, missing diagnostic output, and caller-claimed
execution. Inputs also carry arbitrary excerpts, messages, and suggested fixes
to check that none enter the normalized projection. No lint command or external
service runs.

The Vitest test requires exactly these six case IDs and checks rule, path, line
interval, and change classification against labels authored in the fixture. It
matches labels one to one: duplicates cannot satisfy multiple labels. The two
diagnostic labels produced 2 true positives, 0 false positives, and 0 false
negatives. Precision is 2/2 = 1.00 (true positives / predicted findings), and
recall is 2/2 = 1.00 (true positives / expected findings). The complete empty
review is one clean case and contributes no finding labels; its zero finding
denominators are excluded from these rates.

Evidence availability is counted separately: two cases return unavailable
coverage (missing file inventory and missing diagnostic output), and one
caller-claimed execution case is rejected by the provenance boundary. These
three cases are not counted as clean reviews or scored findings. The corpus
checks projection safety for arbitrary excerpts and suggested fixes. Results
describe only this six-case synthetic replay and the existing normalizer; they
do not establish live markdownlint execution, extraction completeness, a quality
floor, or a CI regression gate.
