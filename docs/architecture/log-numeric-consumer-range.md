# Structured log numeric consumer ranges

`compareLogNumericConsumerRanges` compares two versioned structured log contracts,
their caller supplied numeric range observations, and each reader's supported
ranges. Numeric fields keep the contract's event and field identity. A producer
range is compatible when every value allowed by it is within the reader range;
equal endpoints are compatible. A `null` lower or upper endpoint means that side
has no limit. `{ lower: null, upper: null }` is therefore an explicit unbounded
range, while an absent range entry means no observation was supplied.

Diagnostics are scoped to one consumer, event and field. They include the
producer and reader ranges and mark a mismatch as `existing-mismatch` when it
already exceeded that consumer's limits before, or `newly-incompatible` when it
first exceeds them after. Consumers with different limits are compared
independently. An unbounded reader accepts every valid producer range. Event
renames do not transfer observations to the new event identity.

Both inventories must be complete, and a consumer's numeric field must have
range observations in both versions, for a conclusive comparison. Missing
observations produce one `inconclusive` result rather than being treated as an
unbounded range. Malformed ranges, reversed endpoints, duplicate identities,
non-numeric range targets, and input over 1,000 events, 10,000 fields, 10,000
range entries, 1,000 consumers, 10,000 reader ranges or 20,000 diagnostics throw
a generic `invalid input` error.

This module consumes caller-normalized declarations and ranges only. It does
not infer bounds from samples, change primitive type diagnostics, inspect live
logs, or run a sandbox integration. Its evidence ceiling is `static_tool`; range
provenance, the correctness of normalization, and integration behavior remain
unverified and require the caller and sandbox integration.
