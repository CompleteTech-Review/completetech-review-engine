# Offline Helm indexed Job failure budget evidence

`reviewHelmJobIndexBudget` checks caller-normalized `batch/v1` Job documents
from one rendered chart revision. It preserves chart name and version, render
revision, and each template path and document index in the returned projection
and findings. Input is capped at 10,000 Jobs; output contains normalized fields
only and every result is capped at `static_tool` evidence.

When either `backoffLimitPerIndex` or `maxFailedIndexes` is declared, the check
requires explicit `completionMode: Indexed`, a Pod template
`restartPolicy: Never`, and an explicit nonnegative `completions` count.
`maxFailedIndexes` also requires `backoffLimitPerIndex`. A `maxFailedIndexes`
value greater than the known completions count is reported; equality is valid.
Zero is retained as a declared bound and is distinct from an omitted field.

The caller supplies a capability profile for both fields. A present field that
the profile marks unsupported receives an `unsupported-capability-profile`
finding. The profile is caller-provided evidence and does not discover a cluster
version. The check does not estimate global retry drift, execute a Job or
controller, render Helm, or establish deployed behavior. Malformed normalized
inputs are rejected; missing prerequisites are findings tied to the source
document and chart revision.
