# Jest suite and assertion consistency

`normalizeFrontendJestReport` validates suite status against assertions in each
file before returning normalized test cases. A `passed` file cannot contain a
failed assertion. A `pending` file can contain only `pending` and `todo`
assertions. A `failed` file may contain failed, passed, pending, or todo
assertions. It may have no failed assertions when collection or setup fails.

These per-file checks apply in addition to the existing report-wide counters. A
report with matching totals is still rejected when an individual file's status
contradicts its assertions. Since normalization throws before returning a report,
`associateFrontendJestTests` receives no normalized cases from an invalid report
and cannot create finding links for those assertions.

The supported contract retains pending and todo counts, mixed assertions in a
failed file, and failed setup files with no assertion results. This work validates
Jest JSON only; it does not execute Jest or change other report formats.
