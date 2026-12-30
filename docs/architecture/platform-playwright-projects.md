# PlatformScout Playwright browser projects

`assessPlatformPlaywrightProjects` binds sanitized Playwright test outcomes to a
caller supplied expected browser project inventory and independently verified
test to finding associations. It then passes only correlated test evidence to
`assessPlatformScoutEvidence`.

## Projection rules

- Installation, repository and head SHA must agree across the finding, scope,
  associations and results. A mismatch is rejected.
- Expected project names must be distinct. Unexpected projects are reported but
  cannot contribute coverage or evidence.
- An expected project is executed when it has at least one verified result that
  is not skipped. Projects with only skipped results are reported separately;
  projects without verified results are missing. Missing or skipped projects
  make the effective snapshot incomplete, even when the caller marks the input
  collection complete.
- Evidence is correlated by exact `(project, testId)` pairs from verified
  associations. Titles do not establish identity. Only verified test outcomes
  from expected projects are considered.
- Repeated outcomes for one project and test ID are summarized. Identical
  statuses retain their outcome. Mixed statuses, including a failed attempt
  followed by a passing retry, are inconclusive and cannot promote a finding.
- Evidence remains at `test_reproduced`; this projection does not claim runtime
  verification. Only matched failed tests can raise the evidence level.

This is an offline projection. It does not launch browsers or ingest CI data.
The caller must authorize the installation, repository and head; verify report
provenance, current head and execution; establish the expected project inventory
and each test-to-finding association; and verify collection completeness. The
helper does not establish those trust facts from report fields. Live ingestion,
credentials, public exports and publication are outside this contract.
