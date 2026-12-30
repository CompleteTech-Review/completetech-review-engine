# SQLFluff violation regressions

`compareSqlfluffViolationRegressions` compares caller-decoded baseline and head
reports for the pinned SQLFluff version `3.4.2`. The caller supplies one-to-one
file mappings, including moved paths, and explicit baseline-to-head line and
position mappings. A baseline violation matches a head violation only when the
rule code and mapped coordinate agree. Descriptions, SQL text and fix payloads
never participate in matching or appear in results.

Only head violations on changed head lines can be reported as new. Matching uses
counts, so repeated diagnostics retain their multiplicity: each baseline occurrence
can account for one head occurrence. Parsing or templating failure makes only its
paired file comparison unavailable; other valid file results are retained. Reports
must cover every mapped file exactly once. File, report and coordinate counts are
bounded by the underlying SQLFluff projection and this comparator.

The result is static tool evidence over already-decoded reports. The caller remains
responsible for authenticating both pinned executions, establishing trusted path
and coordinate mappings, and binding reports and changed lines to the intended
revisions. This helper does not execute SQL, expand templates or access a database.
