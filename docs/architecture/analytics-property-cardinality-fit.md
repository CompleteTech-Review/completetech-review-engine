# Analytics property cardinality fit

`checkAnalyticsPropertyCardinalityFit` compares caller-normalized array producer
sites with scoped, versioned analytics event property contracts. It is an offline
metadata check and does not connect to an analytics service.

## Inputs and bounds

The schema has a `complete` flag and event contracts keyed by the exact,
case-sensitive `(event, schemaVersion)` pair. Each event declares array properties
with optional nonnegative integer `minItems` and `maxItems`. A producer site has
that same event and version scope, a relative POSIX path, a positive line, and
array properties represented by one known `length`, an explicit inclusive
`lengthRange`, or `dynamic: true` when static cardinality is unsupported.

The helper accepts at most 1,000 event contracts and producer sites and 10,000
total properties. Event names, schema versions and property names use the
analytics-event-emissions identifier shape. Paths follow the same 1–512 character
relative POSIX convention and line numbers use the same 1–1,000,000 bound.
Duplicate `(event, schemaVersion)` contracts, duplicate properties, duplicate
producer sites, invalid bounds and malformed intervals are rejected. Caller
inputs are not mutated.

A producer interval is compared as an inclusive set of possible lengths.
`array-cardinality-incompatible` means every possible producer length falls
outside a declared bound. `array-cardinality-partially-incompatible` means some
possible lengths satisfy the contract and some violate it. A missing declared
minimum or maximum is unbounded on that side. Empty arrays have length zero and
are checked against declared limits like any other known length. Property and
event matching is exact; renamed events and absent event versions do not get
inferred as matches.

## Diagnostics and evidence

All diagnostics and results carry `model_inferred`. Diagnostics retain event,
schema version, property, producer range, declared range and call-site location,
but no payload values. A dynamic cardinality or missing event/version in a
complete inventory yields an `inconclusive` diagnostic. An incomplete inventory
also yields schema-level uncertainty and cannot establish that an event/version
is missing. Diagnostics are sorted deterministically.

This check only compares normalized declarations and producer metadata. It does
not infer lengths from event frequency, execute application code, inspect event
payloads, or establish that extraction covered a full repository revision. It
is not wired into an analytics service or runtime evidence pipeline.
