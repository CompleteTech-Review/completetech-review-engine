# API contract selected reruns

Issue #510. `resolveSelectedApiContractReruns` resolves a caller-verified selection
of Schemathesis, Pact or Newman cases across initial and selectively retried reports
before calling `bindApiContractCases`.

## Contract

- Inputs are strict and bounded (`scope`, `complete: true`, `inventory`, `reports`,
  `selections`, and `associations`). Arbitrary fields such as report text, annotations,
  or artifact URLs are rejected.
- Every inventory, report, selection, and association must match the request
  `(installationId, repositoryId, headSha)` scope.
- `selections` explicitly map `(tool, logicalCaseId)` to `(reportId, caseId)`.
  Execution order is never inferred from report IDs or case IDs.
- A verified retry report can replace only the selected logical cases while
  untouched cases remain selected from an earlier report.
- Identical case names across different tools remain distinct because selection
  identity includes `tool`.
- Tool mismatches between a selection, its referenced report, and its association
  are rejected.
- Ambiguous selections (duplicate `(tool, logicalCaseId)` or duplicate
  `(reportId, caseId)`), missing selected reports or cases, and associations pointing
  to unselected observations are rejected.
- Only selected cases are passed to `bindApiContractCases`. Independent finding
  associations are required for promotion; an unlinked failure cannot raise a
  finding's evidence level.
- When no reports are selected, the confirmed absence wording from
  `bindApiContractCases` and `evaluateApiShieldCi` is preserved in both finding cards
  and the summary.

## Boundaries

This module stays internal to `@ctr/review`. It does not fetch CI artifacts, infer
execution order, authenticate scopes or associations, parse native tool reports, or
activate live delivery.
