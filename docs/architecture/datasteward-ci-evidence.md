# DataSteward CI evidence

The existing DataSteward manifest names Great Expectations, Pandera, dbt tests
and retention harnesses as enhanced tools. `assessDataStewardCi` assesses a
trusted normalized snapshot of these tools at Tier 1 or 2; it does not fetch,
normalize, authenticate or persist reports. Its caller must authorize the review
scope and sources, verify execution and tier, establish each finding association
independently, and supply the trusted installation, repository and full head SHA.
Matching a reported finding ID alone does not establish that association.
Mismatched scopes are rejected. The offline producer accepts only strict summary
objects for the four declared tool families; observations cannot carry sample rows
or other unrecognized fields, and the top-level request cannot carry a payload
beside the evidence list. A malformed request is rejected as a whole with a generic
error that does not echo rejected values. Only reproduced matches raise the baseline
to `test_reproduced` or, for verified runtime evidence, `runtime_verified`.

An empty complete snapshot states that no CI evidence is available in both card
and summary text. An incomplete snapshot says availability is unknown if empty,
and always identifies itself as incomplete. When records exist but none matches the
finding, both outputs limit the statement to the available records. Completeness
must be established by the caller after all relevant sources have been read
successfully for the head.

Engine owners still need trusted adapters for the companion Action, existing
alerts and check runs, independent finding correlation, current-head authority,
and integration with the specialist runtime and displayed cards and summaries.
The companion Action maintainers must support the upload flow. The existing
[upload boundary](evidence-uploads.md) describes activation prerequisites and
currently accepts only SARIF. This offline projection does not demonstrate a live
customer CI flow or establish those prerequisites.
