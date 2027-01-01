# ReleaseGuard platform upgrade path evidence

`evaluateReleasePlatformUpgradePaths` composes the offline ReleaseGuard JUnit
checks with independently supplied source and destination release identities for
each report artifact and expected finding. It selects reports only when the
expected platform and the exact directed `(sourceRelease, destinationRelease)`
transition match. Reversing the releases is a different path. Overlapping
platform matrices therefore do not let a failure from another transition
reproduce a finding. Matches retain the original input report index and the
normalized JUnit test index.

The complete report inventory is validated before path selection, including
reports not selected by any finding. An artifact ID cannot claim different
platform or directed release ownership. A complete snapshot with no reports
keeps the existing “No ReleaseGuard CI evidence available.” wording; an
incomplete snapshot keeps “ReleaseGuard CI evidence availability is unknown.”
Only a unique failed test on the selected path can raise model or static
evidence to `test_reproduced`. Passing, skipped, errored, ambiguous, or missing
evidence does not promote, and stronger existing evidence is preserved.

This is an offline composition over normalized JUnit data. The trusted caller
must independently attest artifact provenance, platform, source and destination
release identities, finding-to-test meaning, authorization, head freshness and
snapshot completeness. It does not execute migrations, authenticate GitHub
artifacts, establish that a release transition was actually run, or connect the
result to live ReleaseGuard presentation. Cargo tooling is unchanged.
