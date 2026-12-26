# ReleaseGuard customer CI evidence

The specialist inventory already declares `cargo-semver-checks` and
`migration-compatibility-tests` at tier 1. The shared JUnit normalizer already
produces test evidence, and the upload admission component checks installation,
repository and head binding. Those pieces alone do not connect customer CI to a
ReleaseGuard review or prove the provenance of a report.

`evaluateReleaseGuardCi` is an offline evaluation component for normalized JUnit
migration and compatibility test reports. Its trusted caller supplies the same
installation, repository and head for every report, an explicit finding-to-test
association (name, class and repository path), and whether the snapshot is
complete. Every report must have the `migration-compatibility-tests` tool identity,
tier 1 or 2, and test provenance. The function rejects scope mismatches and
unsupported report types. It promotes a finding to `test_reproduced` only for a
single matching failed test; duplicates, errors, skipped and passing tests do not
promote. Stronger existing levels are preserved. Both returned display strings say
when no evidence is available; an incomplete snapshot instead says availability
is unknown and cannot promote a finding.

This component does not establish authorization, current-head consistency,
execution provenance, completeness or the correctness of the finding-to-test
association. These must come from trusted adapters and review logic, not from
customer-supplied report fields or names alone. A failed test is not by itself
proof that an arbitrary finding is reproduced. Callers must validate the
association, including the failure's meaning, before supplying it. The return
value is not persisted or wired to the user-facing card or summary.

Cargo semver reports, existing alerts and check runs are not evaluated here, and
`runtime_verified` is not assigned. The companion Action and production adapters
must provide authenticated normalized evidence and trusted associations. The
current-head storage race and live activation prerequisites remain as described in
[evidence uploads](evidence-uploads.md). The review and presentation maintainers
must connect a complete authorized snapshot and render the result. Until those
integrations and live tests exist, the issue's end-to-end acceptance criteria
remain open.
