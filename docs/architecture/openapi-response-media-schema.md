# Offline OpenAPI 3.1 response media schema shape comparator

`compareOpenApiResponseMediaSchemas` compares top-level JSON response shapes on
retained operations, explicit HTTP status keys and canonical JSON media types in
two caller-decoded OpenAPI 3.1 JSON values. It is an internal, deterministic
comparator, not a complete OpenAPI validator or a compatibility verdict.
`complete` means only that this documented subset was compared; an empty
diagnostic list never establishes API compatibility. `inconclusive` emits one
fixed code and suppresses shape diagnostics when either document is unsupported,
incomplete or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

The document must declare `openapi` matching `3.1.x` (for example `3.1.0`) and
contain `paths` and optional plain object `info`. Paths and operations follow
the same bounded subset as
[the response media delta](openapi-response-media-delta.md): ASCII path keys
beginning with `/`, the eight lowercase HTTP method keys, optional path and
operation parameter arrays, optional operation IDs up to 128 UTF-16 units, and
required response objects.

Response keys must be explicit three-digit HTTP statuses (`100`–`599`), covering
both success and error responses. `default`, ranges, references, extensions and
malformed status keys are inconclusive. Inline responses may contain only
`description`, `content`, `headers` and `links`; `description` must be a
string when present and `headers` and `links` must be plain objects when
present.

A response `content` is optional and, when present, must be a plain object. Its
keys must be bare concrete `type/subtype` tokens using ASCII letters, digits or
`!#$&^_.+-`. Wildcards, parameters, malformed names and duplicate names differing
only by case are inconclusive. Media keys compare case-insensitively and are
emitted in lowercase. Media objects may contain only optional `schema`,
`example`, `examples` and `encoding`; `schema`, `examples` and `encoding` must
be plain objects when present.

For JSON media types (`application/json` and structured syntax suffixes ending
in `+json`, such as `application/problem+json` or `application/vnd.api+json`),
`schema` must be present as an explicit inline plain object without `$ref`,
`$dynamicRef`, `allOf`, `oneOf`, `anyOf`, `not`, `if`, `then` or `else`.

- Top-level `type: "object"` represents the `object` shape. Child properties
  and `required` entries are not inspected or compared here.
- Top-level `type: "array"` represents the `array` shape when `prefixItems` is
  absent and `items` is an explicit inline plain object without reference or
  combinator keywords whose `type` is a single primitive string in
  `string`, `integer`, `number` or `boolean`. Constraint-only changes on `items`
  (such as `minLength`, `minimum`, `pattern` or `format`) do not change the
  shape.

Any other schema shape—including missing schemas, boolean schemas, OpenAPI
`3.0.x` documents, array `type` unions (such as `["object", "null"]`),
references, combinators, tuples (`prefixItems`) or non-primitive array items—is
inconclusive.

## Comparison semantics

Operations match by exact path and lowercase method. Statuses match by exact
three-digit string, and JSON media types match by exact canonical lowercase
name. Non-JSON concrete media types are structurally bounded and validated but
not shape-compared.

- Changing between `object` and `array` on a retained operation, status and JSON
  media type emits `changed-response-media-shape` with `path`, `method`,
  `status`, `mediaType`, `beforeShape`, `afterShape` and
  `evidenceLevel: "static_tool"`.
- Changing the homogeneous primitive `items.type` of a retained `array` response
  emits `changed-response-array-item-type` with `path`, `method`, `status`,
  `mediaType`, `beforeItemType`, `afterItemType` and
  `evidenceLevel: "static_tool"`.
- Removed operations, removed statuses and removed media types emit no shape
  diagnostic, avoiding duplication of their respective diagnostics.
- Unchanged top-level objects with changed child fields and array items that
  only change constraints emit no diagnostic.

Output order is deterministic by path, method, status and media type. Inputs
are not mutated, and diagnostics never echo schema contents or examples.

## Bounds and non-goals

Both decoded values, including uninterpreted fields, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
required.

This helper does not resolve `$ref` or `$dynamicRef`, evaluate unions or
conditional schemas, inspect child object properties, run Spectral or OpenAPI
diff, modify sandbox execution or agent policy, or claim broad compatibility.
No test, drill or load test is implied.
