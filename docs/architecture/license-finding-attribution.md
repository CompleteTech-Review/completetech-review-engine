# Offline file level license finding attribution

`assessLicenseFindingAttribution` takes normalized package license observations,
the review scope, findings, report bindings, and finding bindings. Package
observations are returned separately and are never used to infer a file-level
finding match. A shared package name or version therefore cannot make a report
for one file support a finding about another file.

Each report binding independently supplies installation, repository, full head
SHA, opaque evidence reference, repository relative file path, control identity,
report kind, tier, outcome, source, and evidence level. Each finding binding
independently supplies installation, repository, full head SHA, finding ID,
evidence reference, file path, and control identity. A record is eligible only
when scope, reference, path, and control match on both sides and the finding is
present. Control IDs and paths use exact comparisons. Conflicting duplicate
references are excluded without choosing a winner. Stale or incomplete scope
is rejected.

Eligible evidence is passed to `assessPolicyAuditSnapshot`, retaining its
evidence ranking and card and summary wording, including the complete no-CI
message and incomplete-discovery uncertainty. Passed or inconclusive reports
do not promote findings under that assessor.

This is an offline attribution seam. It does not fetch reports, inspect source
files, parse raw license prose, verify scanner execution, authenticate report
or finding bindings, or decide legal compliance. The caller must independently
establish report provenance, authorization, current head, file/control identity,
finding association, and snapshot completeness before relying on the result.
