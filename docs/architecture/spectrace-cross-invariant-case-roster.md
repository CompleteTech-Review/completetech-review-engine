# SpecTrace cross-invariant case roster

`evaluateSpecTraceCrossInvariantCaseRoster` assesses one shared, normalized
parameterized JUnit inventory against multiple independently authorized
SpecTrace invariant rosters in a single offline call. Each roster entry binds a
stable `caseId` and `invariantId` to an explicit `artifactId`, report-local
`testIndex`, and full review `scope` (`tenantId`, `installationId`,
`repositoryId`, and 40-character lowercase hex `headSha`).

Before projecting any findings or coverage, the evaluator validates every roster
entry against the requested scope, rejects duplicate `caseId` entries, and
rejects duplicate `(artifactId, testIndex)` claims even when the referenced
artifact is absent. Display names and `classname` values are never parsed or
matched across artifacts, so identical names in separate artifacts resolve
independently to their own outcomes.

Links for artifacts present in `reportCopies` are delegated to
`evaluateSpecTraceCiWithArtifacts`, preserving its checks for unknown or
conflicting report copies, inventory scope mismatches, out-of-bounds indexes,
finding head mismatches, and Tier 1/2 failed-only promotion. Stronger existing
evidence levels remain unchanged, and complete empty versus incomplete snapshot
messages are preserved verbatim.

Coverage is returned per invariant with deterministically sorted
`expectedCaseIds`, `observedCaseIds`, `missingCaseIds`, and per-case statuses,
ensuring that a complete sibling invariant cannot hide missing coverage in
another. Skipped, errored, and passing cases are observed without promoting
findings. Absent artifacts appear in `missingCaseIds` and cannot promote.

This is an offline evaluator. It performs no rerun selection, upload, network
access, persistence, or test execution. Inventory authorization, trusted case
to invariant binding, companion Action delivery, and live SpecTrace review
presentation remain outside this module.
