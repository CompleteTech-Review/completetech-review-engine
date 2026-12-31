# Offline OpenAPI request numeric limit delta

`compareOpenApiRequestNumberLimits` compares caller decoded OpenAPI documents.
It is an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` covers only supported inline numeric property
schemas; an empty result does not establish API compatibility. Unsupported or
malformed document shapes return one fixed `inconclusive` diagnostic. Invalid,
cyclic, non JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI `3.1.x` with `paths` and optional plain object
`info`. Traversal, path syntax, operation identity, and request body selection
follow [request properties](openapi-request-properties.md): operations match by
exact path and lowercase HTTP method, and only inline
`application/json` object request schemas participate. The property schemas
must be inline. References, compositions, unsupported keywords and contradictory
numeric ranges make the whole comparison inconclusive. No schema is fetched.

Only properties present on both sides with the same `number` or `integer` type
are compared. Each may define an inclusive `minimum` or `maximum`, or an
exclusive numeric `exclusiveMinimum` or `exclusiveMaximum`, but not both forms
for the same direction. A minimum above the maximum, or equal exclusive bounds,
is contradictory and inconclusive. Other property types and newly added
properties are outside this comparison. Integer intervals are checked for an
allowed integer when both bounds exist; see [empty integer domains](openapi-empty-integer-domain.md)
for the safe arithmetic limits and inconclusive behavior.

## Comparison semantics

A newly added bound produces `new-request-number-limit`. A stricter existing
bound produces `tightened-request-number-limit`. A minimum tightens when its
value rises; a maximum tightens when its value falls. At an equal value,
changing from inclusive to exclusive is also tightening. Widening and unchanged
bounds produce no finding. Each diagnostic includes exact `path`, `method`,
`property`, `limit`, numeric `value`, `exclusive`, and `static_tool` evidence.
Diagnostics are deterministic in path, method, property, then minimum/maximum
order. Responses and request media changes are not compared.

Inputs are caller decoded, are not mutated, and both complete values are
bounded to 20,000 visited values, depth 12, 1,000 keys or array elements, and
512 UTF-16 units per string or key. This helper does not establish runtime
behavior, run tests, fetch schemas, or make generalized compatibility claims.
