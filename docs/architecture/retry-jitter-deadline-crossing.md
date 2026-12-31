# Retry jitter deadline crossing

`compareRetryJitterDeadlineCrossings` compares caller-normalized schedules for
operations in two revisions. Each schedule supplies deterministic durations for
every attempt, a minimum and maximum wait before each retry, one absolute
operation deadline, and an explicit `inclusive` or `exclusive` start rule. The
caller binds source references and completeness to the reviewed snapshots.

For retry `k`, the earliest and latest start offsets add the durations of the
preceding attempts and the corresponding wait bounds through retry `k`. A retry
is `admissible` when even its latest start meets the deadline rule. It is
`jitter-dependent` when the earliest start meets the rule but the latest does
not. It is `never-admissible` when even its earliest start misses. Equality is
admitted only by the inclusive rule. Zero-width wait bounds are deterministic;
the checker does not estimate probabilities or sleep.

Schedules are matched by operation ID, independent of input ordering. The
result reports at most the first retry whose classification worsened for each
operation, with the before and after classifications and all delay bounds in
that retry's contributing prefix. Missing normalized evidence, unsafe integer
arithmetic, and different retry counts between revisions make an operation
unassessable because retry classifications have no matching counterpart.
Reversed ranges and malformed identities are rejected. Results carry
`static_tool` evidence and do not establish source provenance, run runtime retry
behavior, or modify worker retry policy.
