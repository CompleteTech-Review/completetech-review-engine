# PerfLens normalized k6 thresholds

`assessPerfLensK6Thresholds` adapts a caller-verified normalized k6 threshold
summary to the existing `assessPerfLensCi` ranking and presentation path. The
caller supplies the authorized review scope and the summary's own tenant,
installation, repository and head scope. A mismatch, including a stale finding
head, is rejected before evidence is assessed.

A finding matches only the exact scenario, metric, supplied metric tag scope,
statistic and threshold identity. The adapter requires one matching threshold,
an explicit `failed` result, and a sample count at least as large as the
producer-supplied minimum. Missing counts and conflicting pass/fail outcomes are
not evidence. Passed thresholds for other identities do not prevent a distinct
exact breach from supporting its finding. An aborted run is incomplete and
cannot reproduce a finding. Process exit status is not part of the input.

The adapter emits only a synthetic evidence reference and delegates ranking,
scope validation, and empty-evidence card and summary text to
`assessPerfLensCi`. Tag values, customer labels, raw request data, generated
load, and threshold expressions are not returned. These are bounded synthetic
fixtures; this module does not authenticate a producer or connect to customer
CI. The caller must authorize the repository, verify summary provenance and
freshness, and provide a trustworthy minimum observation policy. No evidence
policy or public export is changed.
