# OpenAPI request map value narrowing

`compareOpenApiRequestMapValues` compares caller-decoded OpenAPI documents in
the evidence package. It is an internal structural check, not an OpenAPI
validator or a complete API compatibility verdict. `complete` means only that
the supported document subset was read. Unsupported shapes yield one fixed
`inconclusive` diagnostic, and invalid, cyclic, non-JSON or oversized values
throw `invalid or oversized input`.

## Supported profile

The input must be OpenAPI 3.0.x or 3.1.x with a `paths` object. Operations are
matched by exact path and HTTP method. A request body participates only when
it has an `application/json` media entry with an inline schema. This comparator
handles schemas with `type: object` and an explicit schema-valued
`additionalProperties`, with no non-empty fixed `properties`. An empty
`properties` object is allowed. Dictionary values must be inline primitive
schemas of type `string`, `number`, `integer` or `boolean`.

For strings it recognizes `minLength`, `maxLength` and string `enum`; for
numbers and integers it recognizes `minimum`, `maximum` and numeric `enum`; for
booleans it recognizes boolean `enum`. It accepts common descriptive metadata
on primitive schemas, but does not resolve references. References,
composition, `patternProperties`, non-empty fixed properties, invalid
constraints, and other value schema keywords make the document inconclusive.
Only the exact `application/json` media type is considered.

## Findings

One `narrowed-request-map-values` diagnostic is emitted per retained operation
when the new value schema rules out values accepted by the old schema. Its
`constraints` list identifies each affected constraint in stable order:
type, minimum length, minimum, maximum length, maximum, then enum. Diagnostics
are sorted lexically by path and method. A transition from
`number` to `integer` is narrowing; `integer` to `number` is widening. A new
primitive type or an incompatible type transition is not reported. New lower
bounds, new upper bounds, tighter existing bounds, and newly introduced or
reduced enums are reported. Enum ordering has no meaning. Each finding carries
`static_tool` evidence.

New or removed operations, absent JSON bodies, and schemas without an explicit
dictionary value schema are outside the comparison. Inputs are not mutated and
diagnostics are sorted by path and method. Both complete decoded values,
including ignored content, are bounded to 20,000 visited values, depth 12,
1,000 keys per object or elements per array, and 512 UTF-16 units per string
or key.

The caller remains responsible for authenticating and binding documents to
their repository revisions and detecting duplicate JSON keys lost by parsing.
Static findings do not prove runtime behavior, test execution or general API
compatibility. This helper does not fetch references, invoke live tools or
activate a sandbox.
