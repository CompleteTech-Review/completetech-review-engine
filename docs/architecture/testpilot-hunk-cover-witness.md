# TestPilot hunk cover witnesses

`buildTestpilotHunkCoverWitness` is an internal offline projection over
`buildTestpilotLineMap` and `buildTestpilotHunkAttribution`. For each caller
identified changed hunk, it chooses a deterministic greedy list of test IDs:
at each step it selects the test that covers the most as yet unexplained lines,
breaking equal gains by ascending test ID. Selection stops when the union
explains every observed covered line in the hunk.

The result preserves each hunk's exact uncovered line ranges, observed covered
and changed line totals, and a `fullyCovered` flag. Fully covered means every
changed line in the hunk has an observed hit; partial support retains the
uncovered remainder. Output follows the attribution builder's sorted file and
hunk order. Repeated hunk IDs in separate files remain distinct by their file
path. Totals are checked against real hunk attribution.

This greedy choice is deterministic but does not claim a globally minimum test
set. Inputs inherit the line mapper and hunk attribution validation, including
repository/head binding checks and the 100,000 association limit. Repeated
greedy scoring is additionally capped at 1,000,000 segment checks and fails
with `NormalizationError('size_limit')` when exceeded. No ranges are expanded
into individual lines.

This module is internal to `@ctr/evidence`; it is not added to shared exports
or production wiring. It describes observed per-test coverage only and does
not establish test completeness, execution outcomes, or pass/fail status.
