# Offline ReleaseGuard migration path tests

`evaluateReleaseUpgradePathTests` adds trusted migration path bindings before it
calls `evaluateReleaseGuardCi`. A path is identified by package, starting release,
target revision and migration direction (`upgrade` or `rollback`). Every target
revision must equal the authorized scope head. Each report has a unique report ID
and must bind to exactly one inventoried path with the same path string. Duplicate
path keys, conflicting report IDs, unknown report bindings and stale revisions are
rejected.

Findings carry the same four path identity fields. Their test path must equal the
inventoried path. Evaluation selects only reports bound to that path, then the
existing evaluator requires an exact JUnit class, name and file match and promotes
only one failed case. A reused JUnit name on another starting release or migration
direction is unrelated to that finding. Passing, skipped, error and ambiguous cases
do not promote. Other test cases in a report remain context and cannot match a
finding unless all three test identity fields agree.

Inventories and reports are bounded (1,000 paths, 100 reports and 20,000 cases).
An incomplete inventory makes the result inconclusive and does not promote
findings. Empty evidence uses the existing card and summary message. The underlying
evaluator continues to reject reports for another installation, repository or
head, and continues to enforce normalized tier 1 or 2 JUnit test provenance.

This is an offline evaluator. It does not run package builds or migrations, access
external services, authenticate customer reports, establish trusted bindings,
change evidence policy, or connect to public package exports, CI ingestion or UI.
The caller must provide authenticated report identity and a complete path inventory
bound to the authorized repository head. Production integration and live
provenance remain open.
