# JourneyWise optional analytics null emissions

`compareAnalyticsOptionalNullEmissions` compares caller-normalized event
inventories and per-property observations from base and head revisions. An
observation is keyed by event, property and stable emission identity, with the
head call-site path and line used for attribution. Event names remain part of
the key so separate event versions are evaluated independently.

The helper reports an explicit `null` when the head schema declares that
property non-nullable and the matching base state was not already an
incompatible explicit null. A property may remain optional: omission is
represented as `absent` and is not treated as null. A required property whose
type still includes `null` remains nullable for this check. Literal non-null
values are represented only by the `value` kind; payloads are never accepted
or retained.

Dynamic expressions and unknown schema nullability produce
`model_inferred` uncertainties. Missing property observations are distinct from
present nulls. Findings require complete schema and observation inventories,
and duplicates with conflicting states or locations are rejected. Inputs are
bounded and output ordering is deterministic.

This is offline evidence over caller-supplied normalized data. It does not
extract source, execute producers, establish inventory coverage, or verify that
telemetry reached a service. All findings and uncertainties remain
`model_inferred`; no public export or execution integration is added.
