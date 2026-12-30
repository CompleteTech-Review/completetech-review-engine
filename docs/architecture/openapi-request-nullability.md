# Offline OpenAPI request nullability regression

`compareOpenApiRequestNullability` compares caller-decoded OpenAPI documents. It
is an internal structural comparator, not a complete OpenAPI validator or an API
compatibility verdict. `complete` covers only the supported subset below;
`inconclusive` emits one fixed diagnostic and suppresses change diagnostics if
either document is outside it. Invalid, cyclic, non-JSON or oversized graphs
throw `invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI 3.0.x. Paths use the bounded ASCII form used by
the other OpenAPI evidence comparators. Path items and operations support only
their documented parameter, operation ID, response and request body fields.
Only inline request bodies and inline `application/json` media schemas are
compared. The body schema must be an object with `type: object`, optional
`properties`, and optional unique string `required` names. Each property schema
must be inline and have an explicit OpenAPI 3.0 type (`array`, `boolean`,
`integer`, `number`, `object` or `string`), with optional boolean `nullable`.
Omitted `nullable` means false. Other property schema keywords, references,
composition and OpenAPI 3.1 nullable unions are unsupported. No examples or
schema values are read into diagnostics.

## Comparison semantics

Operations pair by exact path and HTTP method, and properties pair by exact
name within the `application/json` media type. A diagnostic is emitted when a
property exists on both sides, had `nullable: true` before, and has `nullable:
false` or omitted `nullable` after. This applies to both required and optional
properties: omission of an optional property remains distinct from supplying
null. Added or removed properties, new or removed operations, other media
types, unchanged nullable properties, and changes that make a property nullable
do not produce findings. Findings are ordered by path, method and property and
use `static_tool` evidence. Response schemas are ignored.

## Bounds and limitations

The entire decoded inputs, including ignored responses and non-JSON media
schemas, are bounded to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key. Plain JSON
objects and dense arrays are expected. The comparator does not resolve
references, infer omitted types, or establish runtime behavior. Callers remain
responsible for trustworthy complete documents, duplicate-key detection,
execution authorization and binding inputs to the correct repository and
revisions. No sandbox, CI, UI, shared export or live system integration is
implied.
