# Journey analytics identity continuity

`checkJourneyAnalyticsIdentityContinuity` checks whether a journey completion
event still carries the same opaque correlation value identity as its matching
start event within the same `(flowId, attemptId)`.

All identities (`flowId`, `attemptId`, `event`, `property`) and opaque
`valueIdentity` strings are supplied by the caller on normalized event
occurrences with explicit positive integer `sequence` positions. Input array
order is not used for pairing or ordering.

The helper distinguishes:

- `correlation-mismatch`: both start and completion are uniquely paired in one
  flow and attempt, both carry a value for the correlation property, and the
  opaque values differ.
- `missing-correlation-value`: start and completion are uniquely paired, and the
  property value is absent or null on `start`, `completion`, or `both`.
- `inconclusive`: `incomplete-trace`, `duplicate-sequence-position`,
  `ambiguous-duplicate-start`, `ambiguous-duplicate-completion`,
  `missing-start`, `missing-completion`, or `completion-before-start`.

Identical opaque values in different flows are never paired across flows.
Diagnostics report flow, attempt, event names, property names, sequence numbers,
and call-site locations without emitting value tokens or raw analytics payloads.
Validation error messages likewise avoid echoing value tokens.

This helper is package-private inside `@ctr/evidence`, performs no telemetry
collection, assumes no vendor schema, and is not wired into the JourneyWise
runtime or manifest execution. Outputs are capped at `model_inferred`.
