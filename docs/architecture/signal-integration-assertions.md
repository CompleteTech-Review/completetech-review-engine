# SignalWatch telemetry integration assertions

`assessSignalIntegrationAssertionsForTenant` projects bounded, sanitized test
assertion identities through the existing `assessSignalWatchEvidenceForTenant`
path. Each assertion carries a tenant, installation, repository, head, test run,
test case, assertion and finding identity. A separate Tier 1 execution binding
must agree on tenant, installation, repository, head and test run before an
assertion can contribute evidence. Multiple assertions in one case remain
independent. Duplicate evidence references are deduplicated by the existing
projection.

Only a failed assertion from an executed binding becomes `test_reproduced`.
Passed, skipped and nonexecuted assertions do not reproduce a finding, and test
evidence never becomes `runtime_verified`. A complete empty collection says no
CI evidence is available; an incomplete empty collection says availability is
unknown. Card and summary use the same wording.

Inputs allow only bounded identity strings and explicit statuses. The strict
schemas reject extra fields, including spans, raw logs and endpoint addresses.
The caller must authorize the tenant and scope, verify current-head freshness,
collection completeness, test execution, finding correlation and the provenance
of the independent binding. Caller-supplied identity equality does not
authenticate these claims. This offline helper does not ingest telemetry, run
tests, access credentials or alter public exports. Live ingestion, credential
handling and publication remain open for their owning maintainers.
