# Offline retry taxonomy delta

`diffRetryTaxonomy` compares two caller-normalized, complete snapshots for one
repository at distinct revisions. Each policy has a stable bounded ID and source
coordinate and an explicit retry list; an unavailable retry list is rejected rather
than treated as empty. Every policy and classification source that is supplied must
match its snapshot repository and revision. The caller is responsible for authenticating both
revisions, binding their contents, and establishing that the inventories are
complete. Policy IDs must be unique within each snapshot. The component validates
each snapshot with `validateRetryPolicies` before comparing it.

For each policy at the head revision, a terminal retry is reported only when it is
newly introduced. A policy added at the head has an empty base retry list. A terminal
error newly added to a policy's retry list is `retry-list-changed`. An error already
on the base retry list that changed from retryable to terminal is
`reclassified-existing-error`. Existing terminal retries are not reported again.
Missing or unknown base classifications, conflicting
classifications, and missing head attribution are `inconclusive`; an absent or
conflicting head classification does not produce a terminal-retry delta. Policies
are matched by ID, so source line movement does not change identity. When multiple
policies share an error, each policy receives its own diagnostic.

Inputs are limited to 1,000 policies and 1,000 classifications per snapshot, with
the existing validator's aggregate retry-entry and field bounds. Malformed inputs,
duplicate IDs, repository mismatches, and mixed record revisions are rejected with
a generic error. Diagnostics carry only the head policy and classification source
coordinates, fixed symbolic error IDs, and `static_tool` evidence. This is an
offline comparison, not proof that a static tool ran, an execution of runtime retry
behavior, or a production error-handling change.

The helper does not extract policies or classifications, authenticate GitHub
revisions, or verify inventory completeness. Those caller integrations and any
live or CI evidence remain open for their owners. It does not change runtime retry
behavior or make a review or approval decision.
