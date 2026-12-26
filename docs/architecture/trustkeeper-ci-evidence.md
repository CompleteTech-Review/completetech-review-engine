# TrustKeeper CI evidence assessment

`assessTrustKeeperCi` is a pure offline assessment boundary. It accepts an admitted
installation, repository and head, a finding and independently verified correlations.
Only tier 1 or 2 observations with the same scope and finding ID and a reproduced
outcome can raise the finding to `test_reproduced` or `runtime_verified`. It retains
stronger prior evidence and returns a plain absence message for both card and summary
when no qualifying observation exists. It does not persist or publish either string.

The caller must independently authorize and verify the scope, execution source,
outcome and finding correlation; a test failure, passing test, annotation, path match,
or uploader-supplied finding ID alone does not establish reproduction. Never pass raw
model or upload claims as correlations. The existing evidence upload admission has
freshness and provisioning prerequisites, accepts SARIF only, and check annotations
are static evidence. The companion Action, trusted correlation adapter and production
review/card integration are not implemented by this boundary. Until those exist this
function does not ingest customer CI or change published findings.
