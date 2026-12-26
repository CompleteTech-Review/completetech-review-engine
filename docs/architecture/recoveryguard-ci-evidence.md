# RecoveryGuard CI evidence

The existing RecoveryGuard manifest lists isolated restore drills and RPO/RTO
measurements as Tier 1 evidence. The inventory and generic evidence machinery do
not themselves run a drill or ingest these results.

`evaluateRecoveryGuardEvidence` projects a complete, trusted normalized CI
snapshot for one finding. The caller must authorize each source, independently
verify its tier, outcome and correlation to the finding, and supply the trusted
review installation, repository and current head. A report's own fingerprint,
a matching path, or a passing check alone does not establish reproduction. The
projection rejects mismatched installation, repository or head, invalid tiers,
and mixed scopes. Only a matching reproduced test or runtime result can raise
its evidence level; an existing stronger level is preserved. An incomplete
snapshot cannot raise a level and reports unknown availability. A complete empty
snapshot reports no CI evidence. `recoveryGuardCiEvidenceText` provides the same
plain wording for a card and summary. A snapshot must cover the relevant sources
before its caller marks it complete; no match for one finding is not proof that
no CI ran.

This is an offline projection, not an ingestion or authorization endpoint. The
existing [upload boundary](evidence-uploads.md) accepts SARIF only, and its
current-head/storage race remains an activation prerequisite. The integration
owners must implement trusted restore drill and measurement normalization,
Action and alert/check-run discovery, source authorization, current-head binding,
and independent finding correlation. Runtime and UI owners must connect the
projection and its wording to the review, card and summary. Action maintainers
must test customer uploads, and integration owners must verify live GitHub
sources. Until then the issue's end-to-end ingestion and presentation criteria
remain open; no restore drill or RPO/RTO measurement was performed here.
