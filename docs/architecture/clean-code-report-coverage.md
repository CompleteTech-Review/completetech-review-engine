# CleanCode CI report coverage

`checkCleanCodeReportCoverage` checks an authenticated caller's bounded inventory
of expected CI artifacts before it invokes `importCleanCodeCi`. Each inventory
entry binds an artifact ID to one supported tool name and exact version. The
caller also supplies the authorized installation, repository and head scope.
Deliveries must match all of those pins, including the report's tier 1 trusted
provenance, before their SARIF bytes are admitted.

The result reports expected and admitted counts, missing artifact IDs, and
content-free issue codes for unexpected, mismatched and duplicate deliveries.
Multiple matching deliveries for one artifact make that artifact uncovered. A
mismatched attempt is surfaced even when a later corrected replay is accepted;
that replay may complete coverage. A valid report with no SARIF results counts as
delivered, while an absent expected artifact remains missing. The returned
normalized reports preserve the existing static evidence level and importer
limits; they do not promote findings to reproduced tests or runtime verification.

This is an offline completeness check, not an authentication or live CI boundary.
The caller must establish the inventory, execution provenance and scope from a
trusted source. Tests use synthetic SARIF and do not connect to GitHub, customer
CI, SonarQube or SonarCloud. Native tool formats, source integration, production
inventory authority and product card or summary wiring remain open for their
owners.
