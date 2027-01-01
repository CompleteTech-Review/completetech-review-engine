# TrustKeeper CI evidence assessment

`assessTrustKeeperCi` is a pure offline assessment boundary. It accepts an admitted
installation, repository and head, a finding and independently verified correlations.
The finding must have the admitted head; IDs are compared exactly. Only Tier 1 or 2
observations with the same scope and finding ID and a reproduced outcome can raise
the finding to `test_reproduced` or `runtime_verified`. It retains stronger prior
evidence. Its three-argument behavior remains available to callers without snapshot
completeness.

`assessTrustKeeperCiSnapshot` accepts the same trusted scope and evidence with a list
of findings and an explicit completeness assertion. For each finding and the review
summary, a complete snapshot with no current-scope Tier 1 or 2 observations confirms
that CI evidence is absent; an incomplete snapshot with no such observations reports
unknown availability. When current-scope observations exist but none reproduces a
finding, the card says evidence is available without reproduction. The summary reports
whether any finding was reproduced. Tier 0 and records from another installation,
repository or head cannot establish availability or promote a finding. Both paths
reuse the same exact matching and evidence ranking behavior. The function does not
persist or publish its results.

The snapshot parser validates the bounded evidence array once. Assessment then makes
one pass over the parsed observations, keeping review-wide current-scope availability
separate from the strongest reproduced evidence indexed by exact finding ID. It makes
one pass over findings to apply the shared ranking rule. This keeps batch work linear
in the snapshot limits (up to 1,000 findings and 10,000 observations) and avoids
re-parsing or rescanning the evidence per finding. Duplicate observations and input
order do not change the strongest result.

The caller must independently authorize and verify the scope, execution source,
outcome, finding correlation and snapshot completeness; a test failure, passing test,
annotation, path match, or uploader-supplied finding ID alone does not establish
reproduction. Never pass raw model or upload claims as correlations. The existing
evidence upload admission has freshness and provisioning prerequisites, accepts SARIF
only, and check annotations are static evidence. The companion Action, trusted
correlation adapter and production review/card integration are not implemented by this
boundary. Until those exist this function does not ingest customer CI or change
published findings.
