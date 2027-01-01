# TestPilot covering test sets

`buildTestpilotCoveringTestSets` is an internal offline query over an existing
`buildTestpilotLineMap` result. The caller supplies the same changed file ranges
used to build the map, plus the ranges to inspect. The helper preserves the map's
repository and head binding and rejects requested lines outside those indexed
changes, including selections that cross a disjoint hunk boundary.

For each requested file range, the result lists tests that cover every line and
tests that cover some, but not all, lines. `noCoverage` contains intervals not
covered by any reported test. The calculation intersects and combines ranges;
it never expands a large selection into individual line numbers. Separate paths
remain separate even when their line numbers match.

The result also distinguishes missing reports (`missingReportTestIds`) from
explicit zero-hit coverage (`explicitlyUncoveredTestIds`) and uninstrumented
lines (`notInstrumentedTestIds`). A no-coverage interval can therefore reflect
missing evidence, explicit uncovered evidence, uninstrumented lines, or a mix;
the per-test evidence fields show which case applies. Report ordering does not
change the result.

This query answers whether each individual test covers the entire requested
selection. It is not a per-test line total or footprint, and it does not produce
pairwise test overlap or a pairwise combination search. Two tests can jointly
cover a selection while each appears only in the partial set.

Coverage remains contextual evidence. The helper does not establish test
execution, successful checks, report completeness or authorization, and it does
not recommend skipping tests or call GitHub. A trusted caller owns those checks.
