# FrontendForge customer CI evidence

Main already provides the FrontendForge manifest and its Tier 1 tool identifiers,
JUnit and Vitest JSON normalizers, encrypted evidence ingestion, and head-scoped
check-annotation reconciliation. Those components do not establish a complete
FrontendForge CI flow. In particular, the upload endpoint accepts SARIF only and
has the activation limitations in [evidence uploads](evidence-uploads.md).

`evaluateFrontendCi` is an offline projection for normalized JUnit test reports.
A trusted caller must supply a complete current snapshot, independently verify
execution and the installation, repository and head, and explicitly attest which
individual failed test reproduces which finding. A matching path, test name, or
failure alone is insufficient. The projection rejects mismatched scopes, Tier 0,
incomplete snapshots and invalid references. Only a matched failure or error may
promote a finding to `test_reproduced`; it never assigns `runtime_verified` and
preserves stronger existing levels. It emits card and summary text stating when
no CI evidence is available. A complete snapshot must account for all relevant
sources before making that absence assertion, not just JUnit reports. The caller
sets `otherCiEvidencePresent` when other sources contain CI evidence.

The projection does not itself obtain or authenticate evidence, verify matches,
render a dashboard card, or integrate with the specialist runtime. No trusted
matching authority or complete cross-source snapshot is connected here. The
companion Action maintainers and engine owners must complete the upload and
current-head binding prerequisites and connect authorized ingestion, matching,
CI status and actual card/summary rendering. TypeScript and framework-build
adapters, Vitest JSON, alerts, check-run consumption, runtime verification and
live GitHub testing remain unconnected to this projection. Normalized test
records by themselves do not prove a finding was reproduced.
