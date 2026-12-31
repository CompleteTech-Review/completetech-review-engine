# TestPilot line-map sweep oracle

`packages/evidence/test/testpilot-range-oracle.test.ts` checks
`buildTestpilotLineMap` against an independent line-by-line oracle. The fixture
declares small changed-line intervals and per-test LCOV line-hit maps directly;
the expected membership and report classifications are computed from those maps,
not from the production range normalizer or sweep implementation. The test expands
each compressed covered interval back into individual lines and compares the exact
sorted test IDs, counts each covered changed line once, and verifies uncovered,
absent-file and uninstrumented results separately.

Two files contain separated changed ranges, including adjacent ranges in one file.
The per-test hit sets place several range ends beside other tests' starts and keep
another test active across those boundaries. The test reverses changed-file and
report order, checks that no unchanged gap gets membership, and includes an
instrumented report with no hits. Local LCOV bytes exercise the supported fixture
shape; the focused test makes no claim about other formats, sharding, execution,
report authentication or live GitHub behavior.

The bounded fixtures are hand-authored and intentionally small. They cover the
specified sweep boundaries and distinctions, but are not exhaustive over all
integer ranges, report counts, LCOV inputs or combinations of test memberships.
