# Learned suppression overlap audit

`auditSuppressionOverlap` accepts validated learned suppression records, an exact
tenant, repository, agent and fingerprint scope, and a nonempty half-open time range.
It partitions the range at applicable activation, revocation and expiry boundaries,
returns sorted audit references for each interval, includes uncovered intervals, and
coalesces adjacent intervals with identical references. Timestamp offsets are
normalized to UTC milliseconds. Reusing an audit ID for different rule contents is
rejected; identical repeats count once.

The helper is an internal explanation only. It does not select or apply suppressions,
authenticate callers, verify audit provenance, or establish durable state. It relies on
the same caller supplied records and exact scope rules as the learned-suppression
matcher; persistence, authorization and production policy remain caller concerns.
