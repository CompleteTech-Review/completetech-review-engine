# TestPilot changed-line coverage depth

`buildTestpilotLineMap` returns a deterministic interval map for independently attributed per-test coverage reports against changed file ranges. Each covered interval includes its sorted distinct `testIds`, `testCount`, and `exclusiveTestId` (the only covering test, or `null` when multiple tests cover the interval). Overlapping coverage records from the same test count once because active coverage is tracked by test identity.

Each file has a summary of changed, covered, exclusively covered and shared lines. The summary also totals explicit zero-hit and uninstrumented lines across reported tests; a file absent from a report contributes neither. Each per-test file report has its own covered, exclusive, shared, uncovered and uninstrumented line totals and keeps uncovered and uninstrumented ranges separate. Empty report lists and absent files remain distinguishable through the existing `reports` records.

The endpoint sweep partitions ranges where attribution changes and does not expand large ranges into individual lines. Adjacent intervals naturally coalesce when the active sorted test set is unchanged. File paths and test IDs are sorted, and summaries are calculated from inclusive range lengths. Existing report, changed-line, work and association limits remain in force.

Coverage is contextual evidence only. The mapper does not infer test outcomes, mark checks as passing, schedule tests or call GitHub. Inputs must still be independently verified and bound to the same repository and head by a trusted caller; a mismatched report head is rejected. This remains an internal offline mapper. GitHub Checks API access and end-to-end pack wiring stay open behind the repository's existing integration dependencies.
