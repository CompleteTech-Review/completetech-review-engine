# TestPilot customer CI evidence

Issue #603. Main already declares test runs, coverage, Hypothesis, fast-check and
Stryker in the TestPilot inventory, and provides generic JUnit and coverage
normalizers, encrypted ingestion and head-scoped check-annotation reconciliation.
These components do not establish a complete TestPilot CI flow.

`evaluateTestPilotCi` projects a complete normalized snapshot supplied by a trusted
caller. Every record must have the same installation, repository and immutable
head as the snapshot, a unique ID and tier 1 or 2. The caller must authorize the
scope, verify execution and outcomes, independently attest each finding match,
and validate the provenance of any existing finding level. A failed test or
runtime observation explicitly matched to a finding can raise its level to
`test_reproduced` or `runtime_verified`; passed, skipped and unmatched records
cannot. Coverage, alerts and check runs are contextual, even when matched: a
coverage percentage or annotation does not prove reproduction. Existing stronger
levels are preserved. A complete snapshot must account for all relevant sources
before asserting that no CI evidence exists. The returned card and summary text
are presentation data, not a published review or policy decision.

This projection neither authenticates nor fetches, normalizes, matches, persists or
publishes evidence. The companion Action maintainers and engine integrators must
connect authorized ingestion, trusted matches, current-head revalidation and
actual card and summary rendering. The upload endpoint accepts SARIF only and
has a head-change race described in [the upload boundary](evidence-uploads.md).
Adapters for Hypothesis, fast-check, Stryker and the other sources and live
GitHub verification remain open. The owner must identify the authoritative
specification to confirm the complete tool and tier policy.
