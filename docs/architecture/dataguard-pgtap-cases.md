# Offline DataGuard pgTAP case assessment

`assessDataGuardPgTapCases` accepts caller-decoded pgTAP observations and passes
only matching, failed assertions to `assessDataGuardEvidence`. The caller supplies
the authorized scope, the current scope, suite identity and plan, assertion file,
ordinal and tier, plus a trusted association that repeats the full assertion
coordinate and names the finding. The adapter requires exact equality for those
coordinates and for the current head. Assertion numbers are therefore distinct
across files and suites.

A passing assertion does not reproduce a finding. Skipped, expected-failure and
inconclusive assertions are ignored. A plan mismatch, bailout, truncation or stale
scope prevents every assertion in that suite from raising evidence. Evidence
references are SHA-256 digests of case coordinates; assertion text and SQL are
never returned. The card and summary come from the shared assessor and have
identical text.

This is an offline adapter, not a pgTAP runner or output parser. Caller-decoded
observations, test execution, trusted file/test-to-finding associations, current
scope and snapshot completeness must be independently verified by the integration
that invokes it. No PostgreSQL process or live customer CI evidence is involved.
