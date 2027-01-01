# JourneyWise analytics nullability delta

`compareAnalyticsNullabilityDelta` compares bounded, caller-normalized before
and after inventories. Each property declaration carries its required-key
status separately from an explicit nullability declaration: `nullable`,
`non-null`, or `unknown`. Property identity is the exact event and property
name pair, so same-named properties in different events are independent.

The helper reports `required-property-became-nullable` only when the property is
present and required on both sides, the previous declaration is `non-null`, and
the new declaration is `nullable`. Optional properties and reversed
nullable-to-non-null changes do not produce an observation. Unknown nullability
produces an `inconclusive` observation. Partial inventories produce one
`inconclusive` observation and are not compared. Added and removed properties,
primitive type changes, and removed events remain the responsibility of
`analytics-event-delta`. Conflicting duplicate event or property declarations,
invalid names or types, and inventories larger than 1,000 events or 10,000
properties are rejected.

Observations are sorted by code, event, property, and reason. They contain only
declaration identities and are capped at `model_inferred`; event payload values
are neither accepted nor returned. The caller remains responsible for
normalization and establishing inventory completeness. This offline helper
does not collect telemetry, assume SDK behavior, inspect live traffic, or
connect to the JourneyWise runtime or manifest. Integration and any
evidence-level decision remain open.
