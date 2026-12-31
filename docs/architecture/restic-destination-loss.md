# Restic destination loss comparison (RecoveryGuard)

`reviewResticDestinationLoss` compares `reviewBackupDestinationCoverage` results
for two caller-normalized revisions. Both revisions use the same required source
paths and opaque required repository IDs. A loss is reported when a destination
was `covered` in base and is not `covered` in head. The result says whether
another required destination still covers that source at head.

## Status and evidence

Each loss retains the destination's base and head statuses and the supporting job
references for base coverage and head coverage, exclusions, disabled jobs, and
unknown jobs. Active coverage, exclusions, disabled-only observations, unknown
status, and absence remain distinct. Equivalent replacement job IDs still count
as coverage because jobs are evaluated within their destination rather than
matched by job identity. Source matching includes host identity and normalized
path; destination matching uses the caller-supplied opaque repository ID.

An incomplete inventory is passed through the existing destination reviewer. A
destination without head coverage in that inventory is `unknown` and the result
is marked `uncertain`; it is not reported as proven removal. A job without
repository identity is retained as missing metadata and cannot cover a required
destination. Exclusion patterns follow the existing coverage review behavior.

All results remain `model_inferred` configuration observations. They make no
claim about backup execution, independent copies, snapshot integrity, or
restoration. The caller supplies the requirements; the helper infers no
redundancy policy and performs no live restic integration.
