# PlatformScout project test completeness

`assessPlatformProjectTestCompleteness` is a private offline projection for a
caller supplied roster of required test IDs per Playwright project. It keys
results and finding associations by the exact project and test ID pair, so a
different test in the same project cannot fill a missing roster entry, and the
same test ID in two projects remains two separate requirements. Display titles
never establish identity. Duplicate project rosters and duplicate test IDs
within a project are rejected.

Verified test results are evaluated separately from build results. Builds do
not count as test execution or reproduce findings. Missing, skipped, and
conflicting required pairs are retained in the result and make the snapshot
incomplete. A consistent verified failed test promotes only when its exact pair
has a verified association with the supplied finding. A conflict contributes
no evidence, while an independently verified failure from another expected pair
can still promote. The shared PlatformScout assessor retains stronger existing
evidence and supplies evidence availability wording.

These bounded local fixtures validate the projection contract only. The caller
must authorize the installation and repository, verify report provenance,
execution authenticity, current reviewed head and snapshot completeness, and
establish each finding association. The projection makes no network calls,
does not run tests, and does not change a public API. Live source adapters,
authority checks, and review card delivery remain unproven and require the
engine and companion Action maintainers.
