# Structured log consumer array cardinality

`compareLogConsumerArrayCardinality` compares caller-normalized producer item
count ranges before and after a change with explicit consumer minimum and
maximum item counts. Requirements match by event name and complete path segment
array, so equal leaf names under different parents remain independent. Bounds
are inclusive. A producer range becomes too short when its minimum is below the
consumer minimum, and too long when its maximum exceeds the consumer maximum.
`unbounded` is an explicit maximum and exceeds every finite consumer maximum.
The diagnostics distinguish newly possible incompatibilities from ones that
already existed.

Each producer event has its own completeness flag. Complete event pairs remain
comparable when other events are incomplete. A missing bounds observation is
represented by `bounds: null`; it is not equivalent to an explicit unbounded
maximum. Such a requirement gets a `missing-observation` diagnostic and makes
the overall result inconclusive. An event marked incomplete, or an absent event
in an incomplete inventory, gets `incomplete-event`. Optional field presence is
retained separately from item counts: an optional array with a minimum of zero
is still explicitly optional, and absence is not interpreted as an empty array.
This comparator checks array counts only; it does not assess whether a consumer
accepts field absence.

Inputs are bounded to 1,000 events, 10,000 producer fields, 1,000 consumers,
10,000 requirements, eight path segments and 20,000 diagnostics. Counts must be
non-negative safe integers and any finite minimum must not exceed its maximum.
Duplicate event names, paths within an event, consumer IDs or consumer
requirements are invalid. Results are deterministically sorted by event, path,
consumer and diagnostic code. Invalid input throws `invalid input`.

This is deterministic static metadata comparison only. Callers provide accurate
before and after declarations, event completeness, observations, and retained
consumer requirements. The comparator does not ingest logs, infer bounds or
consumer limits, change schemas, or set alert policy. Its evidence ceiling is
`static_tool`; it does not claim runtime or live validation.
