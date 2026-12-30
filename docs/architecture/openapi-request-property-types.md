# Offline OpenAPI request property type changes

`compareOpenApiRequestPropertyTypes` compares two caller-decoded OpenAPI documents. It reports explicit primitive type changes on common inline properties in request representations retained by the same exact path, operation, and media type. This is a bounded structural observation, not a complete OpenAPI validator or compatibility verdict.

`complete` covers only the documented inline subset. An empty result does not establish API compatibility. If a retained representation has a common property whose schema cannot be interpreted as an explicit primitive or inline object, the comparator returns `inconclusive` with one fixed diagnostic and suppresses all change findings. Invalid, cyclic, non-JSON, or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain object `info`. Paths and operations follow the bounded ASCII path and method conventions used by `openapi-request-properties`. Path items and operations support the same limited fields as that comparator, including optional path and operation parameter arrays, responses, operation IDs, and request bodies. Operations match by exact path and lowercase method; operation IDs do not participate.

An inline request body contains only optional string `description`, optional boolean `required`, and a plain `content` object. Each media entry contains only `schema`; media types match by exact key. The root schema for a retained media representation must be an inline object schema with `type: object`, optional plain `properties`, optional unique string `required` names, and optional boolean `nullable`. Properties recursively use either an explicit primitive schema (`string`, `number`, `integer`, or `boolean`) or the same inline object shape. Primitive and object `nullable` values are validated but do not affect this comparison. In OpenAPI 3.1, a primitive `type` paired only with `null` is treated as nullable; unions of multiple non-null types are unsupported. References, arrays, formats, constraints, composition, and other schema keywords are unsupported.

## Comparison semantics

For each retained operation and media type, only property names present on both sides are compared. Nested object properties are traversed recursively. Additions, removals, requiredness changes, and nullability changes do not produce findings. Integer to number is reported as `widened-request-property-type`; number to integer is `narrowed-request-property-type`; other primitive substitutions are `changed-request-property-type`. Each `static_tool` diagnostic includes the exact path, method, media type, property path as an array of property names, and old and new primitive types. This preserves dots inside property names without ambiguous path parsing.

Diagnostics are deterministic in code-unit order by operation, media type, and property path. Inputs are not mutated. If a common property changes between primitive and object shapes, or either side uses an unsupported schema, the whole comparison is inconclusive. Unsupported or newly added properties outside the common subset do not affect this result.

## Bounds and non-goals

Both complete decoded values, including ignored and unsupported data, are bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are expected. Diagnostics and errors do not echo unsupported input.

The caller must provide trustworthy complete documents, detect duplicate JSON keys lost during parsing, and bind documents to the correct repository and revisions. This helper does not fetch references, access a server, run tests, resolve schemas, or establish broad API compatibility. Its `static_tool` evidence level does not imply runtime behavior or test, drill, or load-test execution.
