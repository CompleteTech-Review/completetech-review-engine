# Tier 1 Jest and JUnit parity

The focused parity test calls `normalizeFrontendJestReport` and `normalizeJunit`
directly with synthetic reports for the same logical test run. An independent
expectation checks each case's outcome and repository-relative file, including
identical test names in separate files and parameterized cases. Both adapters
must report the expected pass, fail and skipped totals and changed-file matches.

JUnit can include a source line. When only the JUnit fixture supplies the failing
case's line, JUnit reports `changed_line` and counts one failing test on a changed
line. Jest's report subset has no assertion line, so it reports `changed_file`
and counts zero failing tests on changed lines. This is an intentional evidence
difference; neither adapter invents a location.

The adapters also retain their own behavior when execution cannot be established
from test cases. Jest accepts a consistent empty JSON report and a failed suite
with no assertion results, returning no test cases in both instances. JUnit
rejects an empty report because it requires at least one testcase. A skipped-only
run is represented by one skipped test case in both formats. Contradictory Jest
aggregate counters and contradictory JUnit suite counters are rejected by their
respective normalizers.

These fixtures exercise normalization contracts only. They do not establish that
a runner executed, validate an external Action or upload contract, or expand the
production adapter inventory.
