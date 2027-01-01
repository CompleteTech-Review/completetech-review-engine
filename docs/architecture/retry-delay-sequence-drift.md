# Retry delay sequence drift

`compareRetryDelaySequenceDrift` compares caller-normalized retry policies from
two revisions of the same repository. Callers explicitly match operation IDs
and supply a minimum delay for each operation and error classification. Retry
ordinals start at 1; the initial call is attempt 1 and has no retry delay.
Only ordinals reachable under both attempt limits are compared.

A new violation is reported when a retry delay met its classification minimum
in the retained policy and falls below it in the candidate policy. The result
includes the exact retry ordinal, both delays and the minimum, so a later
increase cannot hide an earlier reduction when total wait and maximum delay
stay the same. Existing violations are reported separately. Minimums are keyed
by both operation and error, so equal error labels in separate operations do
not share a minimum. A delay equal to its minimum is valid.

Missing reachable entries, attempt counts, sources or minimums, changed error
identity at an ordinal, and unresolved jitter make the result inconclusive.
Retries beyond the shorter attempt limit are ignored. Input collections and
aggregate retry entries are capped at 1,000; output ordering is deterministic.
Results are `static_tool` evidence and do not establish provenance or runtime
behavior. The caller must normalize and bind the records to the reviewed
snapshot. This check does not infer jitter bounds, change scalar backoff
comparison, or parse response-specific `Retry-After` values.
