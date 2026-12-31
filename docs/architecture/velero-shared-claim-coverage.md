# Velero shared claim coverage

`reviewVeleroSharedClaimCoverage` compares caller-normalized baseline and current
inventories and reconciles workload volume observations by explicit PVC
`(namespace, name)` identity. Each workload mount must provide one or more
caller-confirmed volume aliases. The helper translates those aliases to the
existing `reviewVeleroVolumeCoverage` identities and reuses its workload selection,
data inclusion, exclusion, disabled schedule, conflict, and uncertainty rules.

A claim assessment preserves each workload mount outcome. `partially-covered`
means at least one workload mount has declared coverage and at least one does not;
`uncovered` means no mount has declared coverage; `unknown` means no mount is
covered and at least one unresolved declaration prevents a conclusive result.
Revision changes distinguish loss of all declared coverage from reduced coverage
where another workload still covers the claim. The report includes remaining
covering workloads and schedule references, along with workloads that lost their
individual coverage.

Inputs are bounded to 1,000 mounts, schedules, and alternate mechanisms per
inventory, 1,000 aliases per mount, and the existing volume helper's bounded
normalized schedule references. Mount identities and aliases must be explicit,
unique, and bounded identifiers. Unknown or unconfirmed aliases never establish a
match. Equal claim names in different namespaces remain separate claims. Results
are deterministically ordered and malformed input fails with a generic error.

All output is `model_inferred`. Caller supplied declarations do not prove that a
backup succeeded, that data is intact, or that restoration is possible. The helper
is internal and offline: it performs no cluster access and is not wired to package
exports, a normalizer, a RecoveryGuard manifest, or a UI. Authenticated provenance,
live normalization, and integration remain open for their owners.
