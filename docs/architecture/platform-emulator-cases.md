# PlatformScout emulator case evidence

`assessPlatformEmulatorCases` projects normalized emulator results through
`assessPlatformScoutEvidence`. Each expected device is identified by the exact
platform, platform version, and device profile. Evidence association also uses
that identity plus suite and case ID; case names or titles alone cannot bind a
result to a finding.

Verified failed test results promote only when a verified association for the
same target, suite, and case points to the current finding. Conflicting retries
are inconclusive. Build failures, skipped targets, incomplete discovery,
unverified results, unexpected targets, and uncorrelated test failures do not
count as reproduced tests; uncorrelated verified failures are counted
separately. Missing and skipped target lists make the assessment incomplete.
The result card and summary come from the shared assessor and do not include
device logs.

This is an offline projection: it does not launch emulators or select a testing
provider. A caller must independently authorize repository access, verify report
provenance and execution, confirm the current head and discovery completeness,
and establish target identities and suite/case-to-finding associations. The
normalized input accepts evidence references only, not device log contents.

No emulator or commercial device testing service was run for this change. Live
source adapters, authenticity checks, association authority, and integration
with review card delivery remain for the engine and companion Action maintainers.
