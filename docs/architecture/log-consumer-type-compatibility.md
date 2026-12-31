# Structured log consumer type compatibility

`compareLogConsumerTypeCompatibility` compares bounded, caller supplied consumer
requirements with two versioned `StructuredLogContract` inventories. Each
requirement names an event and field and lists the primitive types that consumer
accepts. Different consumers can declare different accepted sets for the same
field. The existing consumer interface in `log-consumer-contracts` remains
unchanged; this helper uses `LogTypeConsumer` for the additional type requirement.

A type diagnostic is emitted only when the event and field exist in both
inventories and the after type is not accepted by that consumer. It includes the
consumer id and schema version, both contract versions at the result level, and
the before and after primitive types. A before type that the consumer accepted
is `newly-incompatible`; a before type already outside its accepted set is
`existing-mismatch`. Renamed events and missing fields are outside this check and
remain handled by `compareLogConsumerContracts`, as are presence and nullability.

If either inventory is incomplete, valid input returns `inconclusive` without
type diagnostics. Malformed input and inputs over the limits of 1,000 events,
10,000 fields, 1,000 consumers, 10,000 requirements, or 20,000 diagnostics throw
a generic `invalid input` error. Duplicate consumers, duplicate event/field
requirements, empty accepted sets, duplicate accepted types, and invalid types
are rejected. Input ordering does not affect diagnostic ordering.

The comparison uses only caller supplied declarations and requirements. It does
not inspect example log values, collect telemetry, or access shared services.
`static_tool` is the evidence ceiling; it does not attest to runtime behavior,
tests, drills, load tests, or a live tool run. Inventory completeness, consumer
retention, and snapshot provenance remain caller responsibilities.
