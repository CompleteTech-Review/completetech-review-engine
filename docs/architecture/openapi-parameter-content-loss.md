# Offline OpenAPI parameter content media loss

`compareOpenApiParameterContentLoss` compares two caller-decoded OpenAPI JSON
values. It reports a removed or replaced sole media type for a parameter whose
`(path, method, name, location)` identity is retained. This is a bounded static
comparison, not a complete OpenAPI validator or compatibility verdict.

`complete` means only that the supported subset was compared. An empty result
does not establish API compatibility. Unsupported or ambiguous documents return
one fixed `inconclusive` diagnostic and suppress findings. Invalid, cyclic,
non-JSON or oversized object graphs throw `invalid or oversized input`.

## Supported subset and effective parameters

Documents use OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain object
`info`. Paths begin with `/` and use the documented ASCII path subset. Path
items contain optional parameter arrays and the eight lowercase HTTP method
keys. Operations accept optional parameter arrays, operation IDs and plain
object responses. Other fields at these levels are unsupported.

Inline parameter objects may contain `name`, `in`, optional boolean `required`,
optional `schema`, or optional `content`. Locations are `query`, `header`, `path`
and `cookie`; names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`, and path
parameters require `required: true`. A parameter cannot contain both `schema`
and `content`. Content must have exactly one concrete bare media type key and a
plain object value. Media type identities compare and emit in lowercase.

Path parameters are inherited by each operation. An operation parameter
replaces the path parameter with the same location and name. Duplicate
identities inside either declaration list are unsupported. Header names compare
case-insensitively; query, path and cookie names compare case-sensitively. Same
names in different locations remain distinct. Parameter references are not
resolved and are unsupported. Header parameters named `Accept`, `Content-Type`,
or `Authorization` are ignored case-insensitively before duplicate checks.
They must still satisfy the supported parameter shape and input bounds.

## Comparison and evidence

Only operations retained at the same path and method and parameter identities
retained after applying overrides are compared. If a parameter had one content
media type before and has no content afterward (including a schema-only
declaration), the result is `removed-parameter-content-media-type`. If it has a
different sole content media type afterward, the result is
`replaced-parameter-content-media-type`. The diagnostic includes path, method,
effective parameter name and location, old media identity, new identity (or
`null` when removed), and `evidenceLevel: 'static_tool'`. New content declarations
and parameters absent on either side do not produce findings. Request body
changes are not inspected or inferred.

Results use validator version `1.0.0` and deterministic ordering. Inputs are not
mutated, and diagnostic output does not include parameter schemas or content
examples.

## Bounds and limits

Each entire decoded input, including uninterpreted values, is limited to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are expected.

The caller must provide complete, trustworthy decoded documents, detect
duplicate JSON object keys lost by its parser, and bind inputs to the correct
repository and revisions. The helper does not resolve references, fetch network
resources, run tests or validate schemas. Its static evidence does not establish
runtime behavior, compatibility, or the correctness of the source documents.
