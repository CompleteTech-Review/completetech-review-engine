# Offline OpenAPI nested required property delta

`compareOpenApiNestedRequiredProperties` is a bounded, offline structural
comparison of caller decoded OpenAPI documents. It is a separate pass from the
top level request property comparator. A complete result covers only inline
`application/json` object request schemas and does not establish general API
compatibility. Unsupported nested schema composition or references produce one
fixed inconclusive diagnostic. Invalid, cyclic, non JSON or oversized input
throws `invalid or oversized input`.

## Comparison

Operations match by exact path and lowercase HTTP method. For each retained
operation with an eligible request schema on both sides, the comparator walks
inline object properties that exist on both sides. A child name that is newly
listed in the current object's `required` array produces
`new-required-nested-request-property`, with the leaf name and an escaped JSON
Pointer such as `/profile/a~1b~0c`. Sibling objects are compared by their full
pointer, so identical child names remain distinct.

Nested findings have `static_tool` evidence. `requiredness` is
`unconditional` when every parent property along the path is required and
`conditional-on-parent` when at least one parent property is optional. A new
optional object is not traversed: its descendants have no retained prior shape
to compare. Optional constraints such as string length do not affect required
name comparison. Removed properties, new operations, and request body presence
or media changes are outside this pass.

## Supported data and bounds

Object schema shape is read from plain `properties`, `required`, and
`type: object` data. Required names must be unique strings naming properties.
Other ordinary schema constraints are opaque and do not change this comparison.
References and composition keywords (`$ref`, `$dynamicRef`, `allOf`, `oneOf`,
`anyOf`, and `not`) are unsupported wherever a nested property schema is
inspected; a property shape that cannot be determined also makes the result
inconclusive. No references are fetched.

Both full decoded inputs are bounded to 20,000 visited values, depth 12, 1,000
keys per object or elements per array, and 512 UTF-16 units per string or key.
Inputs are not mutated. The helper is internal to `@ctr/evidence` and is not
added to shared exports. It does not run a general schema validator, fetch
schemas, route requests, or claim runtime evidence.
