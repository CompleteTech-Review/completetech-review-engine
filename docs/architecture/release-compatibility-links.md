# ReleaseGuard compatibility test links

`evaluateReleaseCompatibilityLinks` adapts separately supplied finding inventories,
normalized JUnit reports and verified links to `evaluateReleaseGuardCi`. Each finding
has a stable ID and reviewed head. Report IDs must be unique in the scoped inventory;
report copies refer to those IDs, and links identify a finding plus exact test name,
class and repository path in one report. Equivalent copies of a report ID collapse;
conflicting copies are rejected. A repeated exact test identity within one report is
ambiguous and does not match. Missing report paths cannot match.

Only a uniquely resolved linked case with a failed status can raise `model_inferred`
or `static_tool` evidence to `test_reproduced`. Passing, skipped and error cases do
not promote; `test_reproduced` and `runtime_verified` levels are preserved. A complete
empty inventory reports no available evidence, while incomplete snapshots say
availability is unknown and cannot promote findings. An unrelated report cannot
supply a case because evaluation receives only reports explicitly linked to each
finding.

This is an internal offline adapter for the supported normalized JUnit subset. Its
caller still has to authenticate and authorize the inventory, verify report
provenance and each finding-to-test link, and establish that a snapshot is complete
and current. It does not parse cargo-semver output, evaluate existing alerts or
check runs, activate upload endpoints, persist results, or establish end-to-end
ReleaseGuard integration. The trusted mapping source and live presentation remain
open.
