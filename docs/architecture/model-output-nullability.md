# Offline ModelGuard output nullability

`compareModelOutputNullability` compares caller-decoded ModelGuard object schemas
in a narrow subset. Properties use a scalar type (`string`, `number`, `integer`,
`boolean`, or `null`), or a two-item union containing one of the first four
types and `null`. Union order is ignored. Unsupported keywords, combinators,
types, malformed unions, or invalid required lists make the full comparison
inconclusive with no partial diagnostics.

For property names present in both revisions, the helper reports
`became-nullable` and `became-non-nullable`. Added and removed properties are
ignored, so an absent property remains distinct from a property whose only type
is `null`. The top-level `required` lists are validated but not compared. The
comparison does not inspect other constraints. Diagnostics are ordered by
property name. Results and diagnostics carry `model_inferred` evidence and
validator version `1.0.0`.

The decoded input graph is bounded to 20,000 visited values, depth 12, 1,000
keys per object or array elements, and 512 UTF-16 units per string or key.
Malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

This is an offline schema-delta helper. It does not run a model, validate live
output, resolve references, repair schemas, compare requiredness or ranges, or
establish full schema compatibility. Duplicate JSON object keys already lost
during caller-side decoding cannot be detected. Focused offline verification
uses `packages/evidence/test/model-output-nullability.test.ts`.
