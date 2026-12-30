# JourneyWise analytics event schema delta

`compareAnalyticsEventSchemas` compares caller-normalized declarations for the
base and reviewed head. An inventory contains a completeness flag, events keyed
by exact event name, and each event's declared properties with exact name, type,
and required status. Event and property names are case-sensitive. Property
identity includes its event, so same-named fields on separate events remain
independent. Only declaration metadata is accepted; payload values are not
inspected or returned.

For an event present on both sides, a newly declared required property, a property that becomes required, and a
changed declared property type are reported. Optional property additions are
compatible within this comparison. Removed events are reported. New events are
not reported. No other compatibility claim is made. A partial inventory returns
an `inconclusive` diagnostic instead of deltas. Duplicate event or property
declarations, invalid identifiers or types, and inventories over 1,000 events
or 10,000 properties are rejected deterministically. Output is sorted by exact
identity and inputs are not mutated.

Every comparison is capped at `model_inferred`. The caller must establish that
normalization covers the intended revisions and that both inventories are
complete. This helper does not collect analytics, inspect payloads, run flows,
assert user behavior, authenticate sources, or prove tests or CI execution. It
is an internal evidence helper and is not connected to the JourneyWise runtime
or manifest. Integration and any evidence-level decision remain open.
